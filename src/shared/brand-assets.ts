import lightLogo from "../assets/brand/icon-128.png";
import darkLogo from "../assets/brand/icon-dark-128.png";
import lightFavicon from "../assets/brand/icon-32.png";
import darkFavicon from "../assets/brand/icon-dark-32.png";

export const brandLogos = { light: lightLogo, dark: darkLogo };

/** Match the browser chrome's color scheme for the tab favicon, falling back to document theme. */
export function installBrandFavicon(): void {
  let icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!icon) {
    icon = document.createElement("link");
    icon.rel = "icon";
    icon.type = "image/png";
    document.head.append(icon);
  }
  const media = typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-color-scheme: dark)")
    : null;
  const update = () => {
    const dark = media ? media.matches : document.documentElement.dataset.theme === "dark";
    icon.href = dark ? darkFavicon : lightFavicon;
  };
  update();
  media?.addEventListener?.("change", update);
  if (!media) {
    new MutationObserver(update).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  }
}
