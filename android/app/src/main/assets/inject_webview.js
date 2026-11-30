/* ============================================================================
 * Lecture Saver - WebView ke andar chalne wala recorder
 * ============================================================================
 * Ye file Android app ke assets me jaati hai (build_console.py)
 * aur page load hone se pehle inject hoti hai. Ye wahi logic hai jo
 * page_recorder.js me hai, bas:
 *   - parent Android ko message bhejta hai (AndroidBridge.postMessage)
 *   - save panel nahi banata (app ka apna UI hai)
 *   - chunks base64 me chunks-dump ke through app ko deta hai
 * ==========================================================================*/
(function () {
  "use strict";
  if (window.__lectureSaver) return;

  var S = {
    mse: [],
    mseBytes: 0,
    mseMime: "",
    mseKind: "unknown",
    rec: null,
    recChunks: [],
    recBytes: 0,
    recMime: "",
    pending: "",      // MediaRecorder ka binary, base64 me jaata hai
    dumping: false,
  };

  function send(msg) {
    try {
      if (window.AndroidBridge && window.AndroidBridge.postMessage) {
        window.AndroidBridge.postMessage(JSON.stringify(msg));
      }
    } catch (e) {}
  }

  /* ---------------- A) MSE hook (decrypted hls.js media) ------------------- */
  var SB = window.SourceBuffer && window.SourceBuffer.prototype;
  if (SB && SB.appendBuffer && !SB.__lsPatched) {
    var origAppend = SB.appendBuffer;
    SB.appendBuffer = function (buf) {
      try {
        var src = buf.buffer
          ? buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
          : buf;
        var u8 = new Uint8Array(src);
        S.mse.push(u8);
        S.mseBytes += u8.length;
        if (S.mseKind === "unknown" && u8.length > 8) {
          var tag = String.fromCharCode(u8[4], u8[5], u8[6], u8[7]);
          if (tag === "styp" || tag === "ftyp" || tag === "moof" || tag === "sidx") {
            S.mseKind = "mp4";
          } else if (u8[0] === 0x47) {
            S.mseKind = "ts";
          }
        }
      } catch (e) {}
      return origAppend.call(this, buf);
    };
    SB.__lsPatched = true;
  }

  var MS = window.MediaSource && window.MediaSource.prototype;
  if (MS && MS.addSourceBuffer && !MS.__lsPatched) {
    var origAdd = MS.addSourceBuffer;
    MS.addSourceBuffer = function (m) {
      if (!S.mseMime) S.mseMime = m;
      return origAdd.call(this, m);
    };
    MS.__lsPatched = true;
  }

  /* ---------------- B) MediaRecorder fallback ------------------------------ */
  function pickMime() {
    var list = [
      'video/mp4;codecs="avc1.42E01E,mp4a.40.2"',
      'video/mp4;codecs="avc1.64001E,mp4a.40.2"',
      "video/mp4",
      'video/webm;codecs="vp9,opus"',
      'video/webm;codecs="vp8,opus"',
      "video/webm",
    ];
    for (var i = 0; i < list.length; i++) {
      try {
        if (window.MediaRecorder && MediaRecorder.isTypeSupported(list[i])) return list[i];
      } catch (e) {}
    }
    return "";
  }

  function attach() {
    if (S.rec) return true;
    var v = document.querySelector("video");
    if (!v || !v.captureStream || !window.MediaRecorder) return false;
    var mime = pickMime();
    if (!mime) return false;
    try {
      var rec = new MediaRecorder(v.captureStream(), {
        mimeType: mime,
        videoBitsPerSecond: 3000000,
      });
      rec.ondataavailable = function (e) {
        if (!e.data || !e.data.size) return;
        S.recChunks.push(e.data);
        S.recBytes += e.data.size;
        var rd = new FileReader();
        rd.onloadend = function () {
          var b64 = String(rd.result).split(",")[1] || "";
          send({ type: "rec", b64: b64, done: rec.state === "inactive" });
        };
        rd.readAsDataURL(e.data);
      };
      rec.start(2000);
      S.rec = rec;
      S.recMime = mime;
      send({ type: "log", msg: "recorder attached: " + mime });
      return true;
    } catch (e) {
      send({ type: "log", msg: "recorder attach fail: " + e });
      return false;
    }
  }
  var attachTimer = setInterval(function () {
    if (attach()) clearInterval(attachTimer);
  }, 1500);

  /* ---------------- Player ko play karne ki koshish ------------------------ */
  function poke() {
    try {
      document.querySelectorAll("video").forEach(function (v) {
        v.muted = true;
        var p = v.play();
        if (p && p.catch) p.catch(function () {});
      });
    } catch (e) {}
    var sels = ["button[aria-label*='play' i]", ".vjs-big-play-button",
                "[class*='play-button' i]", "[class*='playButton' i]", "video"];
    for (var i = 0; i < sels.length; i++) {
      try {
        var el = document.querySelector(sels[i]);
        if (el) { el.click(); break; }
      } catch (e) {}
    }
  }
  setInterval(poke, 4000);

  /* ---------------- Status + dump (app inhe call karta hai) ---------------- */
  window.__lsStatus = function () {
    var v = document.querySelector("video");
    var st = {
      mseBytes: S.mseBytes,
      mseKind: S.mseKind,
      mseMime: S.mseMime,
      recBytes: S.recBytes,
      recMime: S.recMime,
      recState: S.rec ? S.rec.state : null,
      current: v ? v.currentTime || 0 : 0,
      duration: v && isFinite(v.duration) ? v.duration : 0,
      ended: v ? !!v.ended : false,
    };
    return JSON.stringify(st);
  };

  /* MSE chunks base64 me nikaalo (bade buffer ke liye chunked). */
  /* Chunked dump: bade lecture (100+ MB) par ek hi giant string memory blow
     kar deti hai. Isliye 2 MB slices base64 me bridge ko bhejte hain aur Java
     unhe seedha file/MediaStore me likhta hai. */
  window.__lsStartDump = function () {
    if (!S.mseBytes || S.dumping) { send({ type: "mse-done", ok: false }); return 0; }
    S.dumping = true;

    var starts = [], acc = 0, i;
    for (i = 0; i < S.mse.length; i++) { starts.push(acc); acc += S.mse[i].length; }
    var total = acc;
    var SLICE = 2 * 1024 * 1024;
    var off = 0, seq = 0;

    function readRange(from, to) {
      var out = new Uint8Array(to - from), wrote = 0;
      for (var k = 0; k < S.mse.length; k++) {
        var cStart = starts[k], cLen = S.mse[k].length, cEnd = cStart + cLen;
        if (cEnd <= from) continue;
        if (cStart >= to) break;
        var s0 = Math.max(from, cStart) - cStart;
        var s1 = Math.min(to, cEnd) - cStart;
        var part = S.mse[k].subarray(s0, s1);
        out.set(part, wrote);
        wrote += part.length;
      }
      return out;
    }

    function toB64(u8) {
      var bin = "", CH = 8192;
      for (var p = 0; p < u8.length; p += CH) {
        bin += String.fromCharCode.apply(null, u8.subarray(p, p + CH));
      }
      return btoa(bin);
    }

    function step() {
      var end = Math.min(off + SLICE, total);
      var b64 = toB64(readRange(off, end));
      send({ type: "mse", b64: b64, seq: seq, last: end >= total,
             kind: S.mseKind, total: total });
      off = end;
      seq += 1;
      if (off < total) {
        setTimeout(step, 0);
      } else {
        S.dumping = false;
        send({ type: "mse-done", ok: true });
      }
    }
    step();
    return total;
  };

  window.__lsClearMse = function () { S.mse = []; S.mseBytes = 0; };

  /* App se manual poke (agar 20s tak capture shuru na ho) */
  window.__lsPoke = function () { poke(); return 1; };

  window.__lsRecStop = function () {
    try { if (S.rec && S.rec.state !== "inactive") S.rec.stop(); } catch (e) {}
  };

  window.__lectureSaver = S;
  send({ type: "ready" });
})();

/* ==================================================================
 * Naya: SITE KA DOWNLOAD BUTTON pakadna (window.fetch / XHR hook)
 *
 * Kyun: aapne bataya — site ka official download button kisi aur browser
 * me kaam karta hai, par app ke WebView me error deta hai. Matlab button
 * jo URL/call karta hai wo VALID hai; sirf WebView ka download handling
 * tootta hai. Isliye hum us call ko page ke andar hi "sunte" hain:
 *   - fetch()/XHR ka URL + method + body record
 *   - response ka status bhi
 *   - jo bhi "download"-jaisa lage (mp4 / download / attachment / save)
 *     use parent ko bhej dete hain
 * ================================================================== */
(function () {
  "use strict";
  if (window.__lsNetHook) return;
  window.__lsNetHook = { calls: [] };

  function interesting(u) {
    if (!u) return false;
    var s = String(u).toLowerCase();
    return s.indexOf("download") >= 0 || s.indexOf(".mp4") >= 0 ||
           s.indexOf("attachment") >= 0 || s.indexOf("/save") >= 0 ||
           s.indexOf("hls") >= 0 || s.indexOf(".m3u8") >= 0 ||
           s.indexOf(".ts") >= 0 || s.indexOf("stream") >= 0;
  }

  function record(u, method, body, status, kind) {
    try {
      var url = String(u);
      window.__lsNetHook.calls.push({ u: url, m: method, s: status, k: kind });
      if (window.__lsNetHook.calls.length > 60) window.__lsNetHook.calls.shift();
      var send = window.AndroidBridge && window.AndroidBridge.postMessage;
      if (send && (interesting(url) || (status && status >= 400))) {
        send(JSON.stringify({
          type: "net",
          kind: kind,
          url: url,
          method: method,
          body: body ? String(body).slice(0, 3000) : "",
          status: status || 0
        }));
      }
    } catch (e) {}
  }

  // --- fetch hook ---
  var _fetch = window.fetch;
  if (_fetch) {
    window.fetch = function (input, init) {
      var url = (typeof input === "string") ? input : (input && input.url) || "";
      var method = (init && init.method) || (input && input.method) || "GET";
      var body = init && init.body;
      return _fetch.apply(this, arguments).then(function (r) {
        try { record(url, method, body, r.status, "fetch"); } catch (e) {}
        return r;
      }, function (e) {
        try { record(url, method, body, 0, "fetch-fail"); } catch (x) {}
        throw e;
      });
    };
  }

  // --- XHR hook ---
  var _open = XMLHttpRequest.prototype.open;
  var _send = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) {
    this.__lsU = u; this.__lsM = m;
    return _open.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function (b) {
    var self = this;
    this.addEventListener("loadend", function () {
      try { record(self.__lsU, self.__lsM, b, self.status, "xhr"); } catch (e) {}
    });
    return _send.apply(this, arguments);
  };

  // --- <a download> / window.open / location change hook ---
  var _winOpen = window.open;
  window.open = function (u) {
    try { record(u, "GET", "", 0, "window.open"); } catch (e) {}
    return _winOpen.apply(this, arguments);
  };

  // --- Ab tak ki calls padhne ke liye (probe isse padhta hai) ---
  window.__lsNetDump = function () {
    return JSON.stringify(window.__lsNetHook.calls.slice(-60));
  };
})();
