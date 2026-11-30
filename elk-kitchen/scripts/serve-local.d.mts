import type { Server } from "node:http";
export function createKitchenServer(o: { upstream: string; distDir?: string; photosDir: string; fetchImpl?: typeof fetch }): Server;
