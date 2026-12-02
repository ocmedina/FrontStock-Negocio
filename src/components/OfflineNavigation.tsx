"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

export default function OfflineNavigation() {
  const pathname = usePathname();

  useEffect(() => {
    const handleClick = (event: MouseEvent) => {
      if (navigator.onLine || event.defaultPrevented || event.button !== 0 ||
          event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest("a[href]");
      if (!(anchor instanceof HTMLAnchorElement) || anchor.target && anchor.target !== "_self" ||
          anchor.hasAttribute("download")) return;

      const destination = new URL(anchor.href, window.location.href);
      if (destination.origin !== window.location.origin || destination.hash &&
          destination.pathname === window.location.pathname) return;

      event.preventDefault();
      window.location.assign(destination.href);
    };

    document.addEventListener("click", handleClick, true);
    return () => document.removeEventListener("click", handleClick, true);
  }, []);

  useEffect(() => {
    if (!pathname.startsWith("/dashboard/") || !navigator.onLine || !("caches" in window)) return;

    void (async () => {
      try {
        const response = await fetch(pathname, { credentials: "same-origin" });
        if (response.ok && new URL(response.url).pathname.startsWith("/dashboard/")) {
          const cache = await caches.open("frontstock-shell-v1");
          await cache.put(pathname, response);
        }
      } catch (error) {
        console.error("[OfflineNavigation] No se pudo guardar la pantalla visitada:", error);
      }
    })();
  }, [pathname]);

  return null;
}
