import type { DesktopAppFlavor } from "../app/DesktopStatePaths.ts";

/**
 * Where the desktop backend's free-port scan starts. Official T3 Code scans from its default
 * port, so R3 starts one above it: R3 never holds the port T3 Code needs when it next starts.
 */
export const desktopBackendStartPort = (flavor: DesktopAppFlavor, defaultPort: number) =>
  flavor === "r3" ? defaultPort + 1 : defaultPort;
