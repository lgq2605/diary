/* OPTIONAL helper for a website that is opened from "Diary of". Copy this one file into your website; the website works the same without it.
   The Diary sends three messages to the website's window (postMessage, {source:'diary-of', ...}):
     portal:session  once, when the website is first opened after the Diary was loaded      { websiteId, sessionId, fresh:true }
     portal:pause    when the visitor leaves the website (the website stays loaded, hidden)
     portal:resume   when the visitor comes back
   Use them to pause music/video/animation/timers while hidden, or to key transient state on `sessionId` (a new id for every Diary load):
       DiaryPortalClient.onSession(s => { if (localStorage['x:sid'] !== s.sessionId) resetTransientState(); });
   Never clear localStorage / IndexedDB here just to start "fresh": that is the visitor's saved data. */
(function (w) {
  'use strict';
  var L = { session: [], pause: [], resume: [] }, last = null;
  function call(k, d) { L[k].forEach(function (f) { try { f(d); } catch (e) { console.error(e); } }); }
  w.addEventListener('message', function (e) {
    var d = e.data; if (!d || d.source !== 'diary-of' || e.source !== w.parent) return;
    if (d.type === 'portal:session') { last = d; call('session', d); } else if (d.type === 'portal:pause') call('pause', d); else if (d.type === 'portal:resume') call('resume', d);
  });
  w.DiaryPortalClient = {
    inDiary: w.parent !== w,
    get sessionId() { return last && last.sessionId; },
    onSession: function (f) { L.session.push(f); if (last) f(last); },
    onPause: function (f) { L.pause.push(f); },
    onResume: function (f) { L.resume.push(f); }
  };
})(window);
