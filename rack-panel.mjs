export function attachRackPanel(handlers) {
  if (window.parent === window || !new URLSearchParams(location.search).has('rack')) return null;
  try {
    const panel = window.parent.attachRackUploadPanel(window, handlers);
    if (!panel) return null;
    document.documentElement.classList.add('rack-upload-panel');

    return {
      ...panel,
      allowsHostname(name) {
        const state = panel.hostnameState(name);
        return state === 'selected' || state === 'unknown';
      },
    };
  } catch {
    return null;
  }
}
