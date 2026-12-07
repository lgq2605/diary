"""Re-captures the physics scene (bodies, fixed objects, constants) from the real page into scene.json.
Needs: pip install playwright && playwright install chromium. Run it after changing the desk layout in index.html."""
import json, os, threading, http.server, socketserver, functools
from playwright.sync_api import sync_playwright
root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
h = functools.partial(http.server.SimpleHTTPRequestHandler, directory=root)
socketserver.TCPServer.allow_reuse_address = True
srv = socketserver.ThreadingTCPServer(("127.0.0.1", 0), h); threading.Thread(target=srv.serve_forever, daemon=True).start()
with sync_playwright() as p:
    b = p.chromium.launch(args=["--use-gl=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"])
    pg = b.new_page(viewport={"width": 1280, "height": 800}); pg.goto(f"http://127.0.0.1:{srv.server_address[1]}/index.html"); pg.wait_for_timeout(2500)
    data = pg.evaluate("""()=>({startZ, st, bodies: bodies.map((b,i)=>({i,kind:b.pen?'pen':b.thin?'thin':'rigid',x:b.x,z:b.z,a:b.a,pts:b.pts,r:b.r,m:b.m,mu:b.mu,mw:b.mw,I:b.I,y:b.y,thin:!!b.thin,pen:!!b.pen}))})""")
    json.dump(data, open(os.path.join(os.path.dirname(__file__), "scene.json"), "w"), indent=1); b.close()
print("scene.json written")
