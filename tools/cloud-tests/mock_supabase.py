#!/usr/bin/env python3
"""TEST TOOL ONLY (not used by the website): a tiny stand-in for a Supabase project, so the whole site can be tried in a browser without an account.

  * serves the site folder (argument 1) over HTTP,
  * answers  POST /rest/v1/rpc/<function>  by calling the REAL functions of supabase-schema.sql in a scratch Postgres, as the low-privilege `anon` role,
  * answers the Storage calls the app makes (upload, public read, remove) with the same rules as the bucket policies of the schema,
  * keeps a call log at /__log (and /__reset) so a test can see what the browser did.

    PGURL=postgresql://user:pw@127.0.0.1/scratchdb python3 mock_supabase.py ./site-folder 8123

The scratch database needs the migration applied and the stub roles/storage schema (see README.md in this folder).
"""
import json, os, re, sys, threading, mimetypes
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
import psycopg2

ROOT = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else ".")
PORT = int(sys.argv[2] if len(sys.argv) > 2 else 8123)
PGURL = os.environ.get("PGURL", "postgresql://tester:x@127.0.0.1/diarytest")
STORE = os.environ.get("MOCK_STORAGE", "/tmp/mock_storage")        # uploaded files survive a restart of this script (so a test can be run in stages)
class Files(dict):
    def __init__(self, sub=""): super().__init__(); self.sub = sub
    @property
    def root(self): return os.path.join(STORE, self.sub) if self.sub else STORE
    def _p(self, k): return os.path.join(self.root, k.replace("/", "__"))
    def __contains__(self, k): return os.path.exists(self._p(k))
    def get(self, k, d=None):
        if k not in self: return d
        return (open(self._p(k) + ".mime").read(), open(self._p(k), "rb").read())
    def __setitem__(self, k, v):
        os.makedirs(self.root, exist_ok=True); open(self._p(k), "wb").write(v[1]); open(self._p(k) + ".mime", "w").write(v[0])
    def pop(self, k, d=None):
        for suffix in ("", ".mime"):
            try: os.remove(self._p(k) + suffix)
            except OSError: pass
    def __iter__(self): return iter([f.replace("__", "/") for f in os.listdir(self.root) if not f.endswith(".mime") and os.path.isfile(os.path.join(self.root, f))] if os.path.isdir(self.root) else [])
BUCKETS = {"diary-media": Files(), "diary-sites": Files("sites")}
FILES = BUCKETS["diary-media"]
LOG = []
LOCK = threading.Lock()

def db():
    c = psycopg2.connect(PGURL); c.autocommit = True
    cur = c.cursor(); cur.execute("set role anon"); return c, cur

_sigs = {}
def signature(fn):
    if fn not in _sigs:
        c, cur = db(); cur.execute("reset role")
        cur.execute("""select p.proargnames, array(select format_type(t, null) from unnest(p.proargtypes) t)
                       from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = %s and p.proname not like '\\_%%'""", (fn,))
        row = cur.fetchone(); c.close()
        _sigs[fn] = row
    return _sigs[fn]

class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass

    def send(self, code, body=b"", ctype="application/json", extra=None):
        if isinstance(body, (dict, list)): body = json.dumps(body).encode()
        self.send_response(code); self.send_header("Content-Type", ctype); self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*"); self.send_header("Cache-Control", "no-store")
        for k, v in (extra or {}).items(): self.send_header(k, v)
        self.end_headers(); self.wfile.write(body)

    def body(self):
        n = int(self.headers.get("Content-Length") or 0); return self.rfile.read(n) if n else b""

    def do_OPTIONS(self):
        self.send(204, b"", extra={"Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*"})

    def do_HEAD(self):
        m = re.match(r"^/storage/v1/object/public/(diary-media|diary-sites)/(.+)$", self.path.split("?")[0])
        self.send_response(200 if m and m.group(2) in BUCKETS[m.group(1)] else 404); self.send_header("Content-Length", "0"); self.send_header("Access-Control-Allow-Origin", "*"); self.end_headers()

    def do_GET(self):
        p = self.path.split("?")[0]
        if p == "/__log": return self.send(200, LOG)
        if p == "/__reset": LOG.clear(); return self.send(200, {"ok": True})
        if p == "/__files": return self.send(200, sorted(FILES))
        if p == "/__sitefiles": return self.send(200, sorted(BUCKETS["diary-sites"]))
        m = re.match(r"^/storage/v1/object/public/(diary-media|diary-sites)/(.+)$", p)
        if m:
            f = BUCKETS[m.group(1)].get(m.group(2))
            return self.send(200, f[1], f[0]) if f else self.send(404, {"statusCode": "404", "error": "not_found", "message": "Object not found"})
        rel = p.lstrip("/") or "index.html"
        fp = os.path.normpath(os.path.join(ROOT, rel))
        if not fp.startswith(ROOT) or not os.path.isfile(fp): return self.send(404, b"not found", "text/plain")
        self.send(200, open(fp, "rb").read(), mimetypes.guess_type(fp)[0] or "application/octet-stream")

    def do_POST(self):
        p = self.path.split("?")[0]; raw = self.body()
        m = re.match(r"^/rest/v1/rpc/([a-z_]+)$", p)
        if m: return self.rpc(m.group(1), raw)
        m = re.match(r"^/storage/v1/object/(diary-media|diary-sites)/(.+)$", p)
        if m: return self.upload(m.group(1), m.group(2), raw)
        self.send(404, {"message": "no route " + p})

    do_PUT = do_POST

    def do_DELETE(self):
        p = self.path.split("?")[0]; raw = self.body()
        m = re.match(r"^/storage/v1/object/(diary-media|diary-sites)$", p)
        if m:
            bucket = m.group(1)
            c, cur = db(); out = []
            prefixes = json.loads(raw or b"{}").get("prefixes") or []
            # like the real Storage API: find the objects with the caller's own rights (needs a SELECT policy), then delete the ones found (needs a DELETE policy)
            cur.execute("select name from storage.objects where bucket_id = %s and name = any(%s)", (bucket, prefixes)); found = [r[0] for r in cur.fetchall()]
            if found:
                cur.execute("delete from storage.objects where bucket_id = %s and name = any(%s) returning name", (bucket, found))
                for (name,) in cur.fetchall(): BUCKETS[bucket].pop(name, None); out.append({"name": name})
            for path in prefixes:
                with LOCK: LOG.append({"kind": "storage", "op": "remove", "path": path, "ok": path in [o["name"] for o in out]})
            c.close(); return self.send(200, out)       # (an empty list with status 200 is exactly what Storage answers when a policy hides the object)
        self.send(404, {"message": "no route"})

    def rpc(self, fn, raw):
        args = json.loads(raw or b"{}"); sig = signature(fn)
        if not sig: return self.send(404, {"code": "PGRST202", "message": "Could not find the function public.%s in the schema cache" % fn})
        names, types = sig
        parts, vals = [], []
        for n, t in zip(names, types):
            if n not in args: continue
            v = args[n]
            if t == "jsonb": v = json.dumps(v)
            parts.append("%s => %%s::%s" % (n, t)); vals.append(v)
        c, cur = db()
        try:
            cur.execute("select public.%s(%s)" % (fn, ", ".join(parts)), vals)
            res = cur.fetchone()[0]
            with LOCK: LOG.append({"kind": "rpc", "fn": fn, "ok": True})
            return self.send(200, res)
        except psycopg2.Error as e:
            with LOCK: LOG.append({"kind": "rpc", "fn": fn, "ok": False, "code": e.pgcode})
            return self.send(403 if e.pgcode == "42501" else 400, {"code": e.pgcode, "message": (e.pgerror or str(e)).split("\n")[0].replace("ERROR:  ", ""), "details": None, "hint": None})
        finally: c.close()

    def upload(self, bucket, path, raw):
        ctype = self.headers.get("Content-Type", "")
        data, mime = raw, "application/octet-stream"
        if ctype.startswith("multipart/form-data"):
            b = re.search(r"boundary=(.+)$", ctype).group(1).encode()
            for part in raw.split(b"--" + b):
                if b'filename=' in part or b'name=""' in part:
                    head, _, body = part.partition(b"\r\n\r\n"); data = body.rsplit(b"\r\n", 1)[0]
                    mm = re.search(rb"Content-Type: ([^\r\n]+)", head); mime = mm.group(1).decode() if mm else mime; break
        else: mime = ctype or mime
        c, cur = db()
        try:
            cur.execute("insert into storage.objects (bucket_id, name) values (%s, %s) returning id", (bucket, path)); cur.fetchone(); ok = True
        except psycopg2.errors.UniqueViolation:
            c.close(); return self.send(400, {"statusCode": "409", "error": "Duplicate", "message": "The resource already exists"})
        except psycopg2.Error:
            ok = False
        c.close()
        if not ok:
            with LOCK: LOG.append({"kind": "storage", "op": "upload", "path": path, "ok": False})
            return self.send(400, {"statusCode": "403", "error": "Unauthorized", "message": "new row violates row-level security policy"})
        BUCKETS[bucket][path] = (mime, data)
        with LOCK: LOG.append({"kind": "storage", "op": "upload", "path": path, "ok": True, "bytes": len(data)})
        self.send(200, {"Key": "diary-media/" + path, "Id": "x"})

if __name__ == "__main__":
    srv = ThreadingHTTPServer(("127.0.0.1", PORT), H)
    print("mock supabase + site on http://127.0.0.1:%d (site folder %s)" % (PORT, ROOT), flush=True)
    srv.serve_forever()
