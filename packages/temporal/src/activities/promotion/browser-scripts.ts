/** Detects supported widgets without disclosing challenge metadata or tokens. */
export const captchaChallengePresent = `Boolean(window.__stormCaptchaCapture?.challenge || document.querySelector('.g-recaptcha[data-sitekey],.cf-turnstile[data-sitekey]'))`;

/** Reports readiness without returning a private CAPTCHA response. */
export const captchaResponsePresent = `(() => {
  const fields=Array.from(document.querySelectorAll('[name="g-recaptcha-response"],[name="cf-turnstile-response"]'));
  return fields.length>0 && fields.every(e=>typeof e.value==='string' && e.value.trim().length>0);
})()`;

/** Stages the solver response without auto-submitting a page. */
export function captchaApplicationScript(token: string): string {
  return `(() => {
    const nodes=document.querySelectorAll('[name="g-recaptcha-response"],[name="cf-turnstile-response"]');
    if(!nodes.length) throw new Error('CAPTCHA response field missing');
    for(const e of nodes) e.value=${JSON.stringify(token)};
    return true;
  })()`;
}

/** Describe the focused control, following focus into Reddit's shadow roots. */
export const focusedControlScript = String.raw`(() => {
  const picker = "r-post-flairs-modal";
  let focused = document.activeElement;
  let inPicker = focused?.closest(picker) != null;
  while (focused?.shadowRoot?.activeElement) {
    focused = focused.shadowRoot.activeElement;
    inPicker ||= focused.closest(picker) !== null;
  }
  const label = focused?.getAttribute("aria-label") ?? focused?.innerText ?? "";
  return {
    tag: focused?.localName ?? "",
    type: focused?.getAttribute("type") ?? null,
    role: focused?.getAttribute("role") ?? null,
    name: label.replace(/\s+/g, " ").trim().slice(0, 200),
    inPicker,
  };
})()`;

/** Newest posts first. Only IDs and times leave the page, never its text. */
export const redditPublicFeedScript = `[...document.querySelectorAll("shreddit-post")].map((post) => ({
  id: post.id.replace(/^t3_/, ""),
  createdAt: post.getAttribute("created-timestamp"),
}))`;
