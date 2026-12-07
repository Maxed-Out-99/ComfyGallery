import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { isDesktopHost, openDesktopGallery, minimizeDesktopGallery, connectBrowserGallery } from "./gallery_host.js";
import { registerGalleryDropHandler, registerGalleryOrigin } from "./gallery_drop.js";
import { initGalleryProgress } from "./gallery_progress.js";

const BUTTON_ID = "comfygallery-launch-button";
const EXTENSION_NAME = "Comfy.ComfyGalleryButton";
const TOGGLE_COMMAND = "ComfyGallery.Toggle";
const DEFAULT_TOGGLE_COMBO = { key: "g" };
let launchPending = false;
let launchLabel;
let launchButton;

function showToast(severity, summary, detail) {
  const toast = app.extensionManager?.toast;
  if (toast?.add) {
    toast.add({ severity, summary, detail, life: 4000 });
    return;
  }

  if (severity === "error") {
    console.error(`${summary}: ${detail}`);
  } else {
    console.log(`${summary}: ${detail}`);
  }
}

async function launchGallery() {
  if (launchPending) return;
  launchPending = true;
  const desktop = isDesktopHost();
  let browserTab = null;
  try {
    if (!desktop) {
      // Reserve a tab during the click itself. Opening it after server startup
      // can lose the user gesture and be rejected by the popup blocker.
      browserTab = window.open("about:blank", "_blank");
      if (!browserTab) {
        showToast("error", "ComfyGallery", "Allow pop-ups for ComfyUI, then click Gallery again.");
        return;
      }
      browserTab.document.title = "Starting ComfyGallery…";
      browserTab.document.body.textContent = "Starting ComfyGallery…";
    }

    const response = await api.fetchApi("/comfygallery/launch", { method: "POST" });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload || payload.status === "error") {
      throw new Error(payload?.message || `Launch failed (HTTP ${response.status})`);
    }

    const targetUrl = payload.url || "http://127.0.0.1:8190";
    registerGalleryOrigin(targetUrl);
    if (desktop) {
      // Desktop sends window.open() to the OS browser. An iframe renders in
      // the existing Electron app and also keeps gallery CSS/shortcuts isolated.
      openDesktopGallery(targetUrl, {
        reload: ["started", "restarted"].includes(payload.status),
        getShortcut: getDesktopShortcut,
        onViewChange: updateLaunchButton,
      });
    } else if (!browserTab.closed) {
      browserTab.location.replace(connectBrowserGallery(browserTab, targetUrl));
    }

    if (payload.status === "restarted") {
      showToast("success", "ComfyGallery", "An outdated ComfyGallery instance was detected and restarted.");
    }
  } catch (error) {
    if (browserTab && !browserTab.closed) browserTab.close();
    showToast("error", "ComfyGallery", `Could not open the gallery: ${error.message || error}`);
  } finally {
    launchPending = false;
  }
}

function getDesktopShortcut() {
  const command = app.extensionManager?.command?.commands?.find(({ id }) => id === TOGGLE_COMMAND);
  const combo = command ? command.keybinding?.combo : DEFAULT_TOGGLE_COMBO;
  return combo ? { key: combo.key, ctrl: Boolean(combo.ctrl), alt: Boolean(combo.alt), shift: Boolean(combo.shift) } : null;
}

function toggleDesktopGallery() {
  if (!minimizeDesktopGallery()) return launchGallery();
}

function suppressShortcutRepeat(event) {
  if (!event.repeat || event.isComposing) return;
  const target = event.composedPath()[0];
  if (target?.isContentEditable || target?.closest?.("input, textarea, select")) return;
  const combo = getDesktopShortcut();
  if (!combo || event.key.toLowerCase() !== combo.key.toLowerCase() ||
      (event.ctrlKey || event.metaKey) !== combo.ctrl || event.altKey !== combo.alt || event.shiftKey !== combo.shift) return;
  event.preventDefault();
  event.stopImmediatePropagation();
}


function createLegacyButton() {
  const menu = document.querySelector(".comfy-menu");
  if (!menu || document.getElementById(BUTTON_ID)) {
    return;
  }

  const button = document.createElement("button");
  button.id = BUTTON_ID;
  button.textContent = "Gallery";
  button.onclick = launchGallery;
  launchButton = launchLabel = button;
  menu.append(button);
}

const STYLE_ID = "comfygallery-button-style";

// The topbar this button sits in is Vue now, and `.comfyui-button` renders as a
// flat grey box beside the themed buttons around it. Restyle from the same CSS
// custom properties core's own <Button variant="secondary"> resolves to, so the
// button follows whatever colour palette is selected instead of hardcoding one.
function injectStyles() {
  if (document.getElementById(STYLE_ID)) {
    return;
  }

  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
#${BUTTON_ID} {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: calc(var(--spacing, 0.25rem) * 2);
  height: calc(var(--spacing, 0.25rem) * 8);
  margin: 0;
  padding: calc(var(--spacing, 0.25rem) * 2);
  border: none;
  border-radius: var(--radius-lg, 0.5rem);
  background-color: var(--secondary-background, #3a3a3a);
  color: var(--base-foreground, #eee);
  font-size: 0.75rem;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  cursor: pointer;
  transition: color 0.15s, background-color 0.15s;
}
#${BUTTON_ID}:hover {
  background-color: var(--secondary-background-hover, #4a4a4a);
}
/* ComfyButton nests our content inside its own <span>, so the icon and label
   need their own flex row to sit on one baseline with a gap. */
#${BUTTON_ID} .comfygallery-button-content {
  display: inline-flex;
  align-items: center;
  gap: calc(var(--spacing, 0.25rem) * 2);
}

`;
  document.head.appendChild(style);
}

function updateLaunchButton(state) {
  if (!launchLabel) return;
  const minimized = state === "minimized";
  launchLabel.textContent = minimized ? "Restore Gallery" : "Gallery";
  launchButton.title = minimized ? "Restore Gallery" : "Open ComfyGallery";
  launchButton.setAttribute("aria-expanded", String(state === "open"));
}

async function createModernButton() {
  if (!app.menu?.actionsGroup || document.getElementById(BUTTON_ID)) {
    return false;
  }

  injectStyles();

  // Icon is an iconify class, not ComfyButton's `icon` option: that emits
  // `mdi mdi-<name>` for a font the frontend no longer ships, which is why this
  // button used to show text only. `icon-[lucide--images]` is verified present
  // in the built CSS -- classes for icons unused at build time don't exist.
  const { ComfyButton } = await import("../../scripts/ui/components/button.js");
  const label = document.createElement("span");
  label.className = "comfygallery-button-content";
  label.innerHTML = '<i class="icon-[lucide--images] size-4"></i>';
  const text = document.createElement("span");
  text.textContent = "Gallery";
  label.append(text);

  const button = new ComfyButton({
    content: label,
    tooltip: "Open ComfyGallery",
    classList: "comfyui-menu-mobile-collapse",
    action: launchGallery,
  });

  button.element.id = BUTTON_ID;
  launchButton = button.element;
  launchLabel = text;
  app.menu.actionsGroup.element.after(button.element);
  return true;
}

app.registerExtension({
  name: EXTENSION_NAME,
  ...(isDesktopHost() && {
    commands: [{ id: TOGGLE_COMMAND, label: "Toggle ComfyGallery", function: toggleDesktopGallery }],
    keybindings: [{ commandId: TOGGLE_COMMAND, combo: DEFAULT_TOGGLE_COMBO }],
  }),
  async setup() {
    registerGalleryDropHandler(showToast);
    initGalleryProgress();
    if (isDesktopHost()) window.addEventListener("keydown", suppressShortcutRepeat, true);
    try {
      const created = await createModernButton();
      if (!created) {
        createLegacyButton();
      }
    } catch {
      createLegacyButton();
    }
  },
});
