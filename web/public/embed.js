/* Untl embed: puts an Untl app or its assistant inside another page.
   <script src="https://run.untl.fyi/embed.js" data-app="TOKEN" data-mode="inline|bubble" async></script>
   With a signed-in end user, mint a short-lived token in your backend and add
   data-token="JWT" (docs/embed-auth.md). The token rides in the frame's URL
   fragment, which the browser never sends to a server. */
(function () {
  var script = document.currentScript;
  if (!script) return;
  var token = script.getAttribute("data-app") || "";
  var mode = script.getAttribute("data-mode") || "inline";
  var userToken = script.getAttribute("data-token") || "";
  if (!/^[0-9a-f]{64}$/i.test(token)) return;
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(userToken)) userToken = "";
  // A page may hold several apps. The same tag twice, or a second bubble, is ignored.
  var seen = (window.__untlEmbed = window.__untlEmbed || {});
  var slot = mode === "bubble" ? "bubble" : token;
  if (seen[slot]) return;
  seen[slot] = true;
  var base = script.src.replace(/\/embed\.js(?:\?.*)?$/, "");
  var src = base + "/a/" + token +
    (userToken ? "#untl-embed=" + encodeURIComponent(userToken) : "");
  function frame(url, title, cls) {
    var el = document.createElement("iframe");
    el.src = url;
    el.title = title;
    el.setAttribute("loading", "lazy");
    el.setAttribute("allow", "clipboard-write; microphone");
    el.style.border = "0";
    el.style.width = "100%";
    el.style.display = "block";
    if (cls) el.className = cls;
    return el;
  }
  if (mode === "bubble") {
    var css =
      ".untl-eb-btn{position:fixed;right:20px;bottom:20px;z-index:2147483000;display:flex;align-items:center;justify-content:center;width:52px;height:52px;border:0;border-radius:50%;background:#14171c;color:#fff;box-shadow:0 6px 20px rgba(20,23,28,.28);cursor:pointer;padding:0}" +
      ".untl-eb-btn:hover{background:#254fff}" +
      ".untl-eb-btn svg{width:24px;height:24px;fill:none;stroke:currentColor;stroke-width:1.6}" +
      ".untl-eb-wrap{position:fixed;right:20px;bottom:84px;z-index:2147483000;width:min(390px,calc(100vw - 24px));height:min(600px,calc(100vh - 110px));border:1px solid #e3e6eb;border-radius:14px;background:#fff;box-shadow:0 12px 32px rgba(20,23,28,.18);overflow:hidden;display:none}" +
      ".untl-eb-wrap.is-open{display:block}" +
      "@media(max-width:640px){.untl-eb-wrap{inset:0;width:100vw;height:100vh;border-radius:0}.untl-eb-btn{right:14px;bottom:14px}}";
    var style = document.createElement("style");
    style.textContent = css;
    document.head.appendChild(style);
    var button = document.createElement("button");
    button.type = "button";
    button.className = "untl-eb-btn";
    button.setAttribute("aria-label", "Open assistant");
    button.setAttribute("aria-expanded", "false");
    button.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12a8 8 0 0 1-8 8H6l-3 2 1-5a8 8 0 1 1 17-3Z"/></svg>';
    var wrap = document.createElement("div");
    wrap.className = "untl-eb-wrap";
    var panel = null;
    button.addEventListener("click", function () {
      var open = wrap.classList.toggle("is-open");
      button.setAttribute("aria-expanded", open ? "true" : "false");
      button.setAttribute("aria-label", open ? "Close assistant" : "Open assistant");
      if (open && !panel) {
        panel = frame(src + "?view=assistant", "Untl assistant");
        panel.style.height = "100%";
        wrap.appendChild(panel);
      }
      if (panel) panel.style.visibility = open ? "visible" : "hidden";
    });
    document.body.appendChild(wrap);
    document.body.appendChild(button);
    return;
  }
  var inline = frame(src, "Untl app");
  inline.style.height = "520px";
  inline.style.borderRadius = "12px";
  script.parentNode.insertBefore(inline, script);
  window.addEventListener("message", function (event) {
    if (event.origin !== base) return;
    if (event.source !== inline.contentWindow) return;
    var data = event.data;
    if (!data || data.untl !== 1 || data.type !== "height") return;
    var height = Number(data.height);
    if (!isFinite(height) || height < 120) return;
    inline.style.height = Math.min(4000, Math.round(height)) + "px";
  });
})();
