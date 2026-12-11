/** Registration resolves before installation. Only an activated worker can
 * guarantee a cold launch, especially on the very first visit. */
export async function registerOfflineWorker(): Promise<ServiceWorker> {
  const registration = await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
  const worker = registration.installing ?? registration.waiting ?? registration.active;
  if (!worker) throw new Error("Die Registrierung enthält keinen Offline-Worker.");
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      worker.removeEventListener("statechange", checkState);
      reject(new Error("Der Offline-Worker wurde nach 30 Sekunden nicht aktiviert."));
    }, 30_000);
    const checkState = () => {
      if (worker.state !== "activated" && worker.state !== "redundant") return;
      clearTimeout(timer);
      worker.removeEventListener("statechange", checkState);
      if (worker.state === "activated") resolve(worker);
      else reject(new Error("Der Offline-Worker konnte die Startseite oder ihre Dateien nicht installieren."));
    };
    worker.addEventListener("statechange", checkState);
    checkState();
  });
}

/** Recheck the launch assets on a download, even for an already active worker.
 * A failed check must prevent both the saved index entry and the success toast. */
export async function prepareOfflinePlayback(): Promise<void> {
  if (!("serviceWorker" in navigator)) {
    throw new Error("Dieser Browser unterstützt keine Service Worker für die Offline-Wiedergabe.");
  }
  if (process.env.NODE_ENV !== "production") {
    throw new Error("Offline-Wiedergabe benötigt einen Produktionsbuild mit Service Worker.");
  }
  const worker = await registerOfflineWorker();
  const { port1, port2 } = new MessageChannel();
  const deadline = AbortSignal.timeout(30_000);
  try {
    await new Promise<void>((resolve, reject) => {
      deadline.onabort = () => reject(new Error("Die Prüfung des Offline-Starts hat nach 30 Sekunden nicht geantwortet."));
      port1.onmessage = ({ data }) => {
        if (data?.ready === true) resolve();
        else reject(new Error(typeof data?.error === "string" ? data.error : "Ungültige Antwort des Offline-Workers."));
      };
      port1.onmessageerror = () => reject(new Error("Antwort des Offline-Workers konnte nicht gelesen werden."));
      worker.postMessage("prepare-offline-shell", [port2]);
    });
  } finally {
    deadline.onabort = null;
    port1.close();
  }
}
