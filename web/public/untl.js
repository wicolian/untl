// Public, framework-independent loader. The host provides only a run ID.
(() => {
  if (customElements.get("untl-app")) return;
  class UntlApp extends HTMLElement {
    static observedAttributes = ["app-id", "label"];
    connectedCallback() {
      this.renderApp();
    }
    attributeChangedCallback() {
      if (this.isConnected) this.renderApp();
    }
    renderApp() {
      const id = this.getAttribute("app-id");
      if (!id || !/^[a-f0-9]{64}$/.test(id)) {
        this.textContent = "Check the Untl app ID.";
        return;
      }
      const frame = document.createElement("iframe");
      frame.src = "https://run.untl.fyi/embed/" + id;
      frame.title = this.getAttribute("label") || "Assigned work";
      frame.referrerPolicy = "no-referrer";
      frame.setAttribute(
        "sandbox",
        "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-pointer-lock",
      );
      frame.setAttribute("allow", "pointer-lock");
      frame.style.cssText =
        "display:block;width:100%;height:var(--untl-height,clamp(440px,72dvh,820px));border:0";
      this.style.display = "block";
      this.replaceChildren(frame);
    }
  }
  customElements.define("untl-app", UntlApp);
})();
