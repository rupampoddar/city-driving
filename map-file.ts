import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { Plugin } from "vite";
import { validate } from "./src/editor/rules.ts";
import { validateDesert } from "./src/editor/desert-rules.ts";
import { validateMountain } from "./src/editor/mountain-rules.ts";

export function format(plan: unknown) {
  return (
    JSON.stringify(plan, null, 2).replace(
      /\[\n\s*(-?[\d.]+),\n\s*(-?[\d.]+)\s*\]/g,
      "[$1, $2]",
    ) + "\n"
  );
}

export function mapFile(): Plugin {
  let files: { city: string; desert: string; mountain: string };
  const version = (raw: string) =>
    createHash("sha256").update(raw).digest("hex");
  return {
    name: "local-map",
    apply: "serve",
    configResolved({ root }) {
      files = {
        city: resolve(root, "src/city/plan.json"),
        desert: resolve(root, "src/places/desert.json"),
        mountain: resolve(root, "src/places/highcrest.json"),
      };
    },
    handleHotUpdate({ file: changed, server }) {
      if (changed !== files.city && changed !== files.desert && changed !== files.mountain) return;
      server.moduleGraph.invalidateAll();
      server.ws.send({ type: "custom", event: "map-saved" });
      return [];
    },
    configureServer(server) {
      server.middlewares.use("/__map", async (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        const error = (code: number, message: string) => {
          res.statusCode = code;
          res.end(message);
        };
        const host = req.headers.host;
        if (
          !["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(
            req.socket.remoteAddress ?? "",
          ) ||
          !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host ?? "")
        )
          return error(403, "Open the editor on localhost.");
        try {
          const place = new URL(req.url ?? "", "http://" + host).searchParams.get("place") ?? "city";
          if (place !== "city" && place !== "desert" && place !== "mountain") return error(400, "Unknown place.");
          const file = files[place];
          if (req.method === "GET") {
            const raw = readFileSync(file, "utf8");
            return res.end(
              JSON.stringify({ version: version(raw), plan: JSON.parse(raw) }),
            );
          }
          if (
            req.method !== "POST" ||
            req.headers.origin !== "http://" + host ||
            req.headers["content-type"]?.split(";")[0] !== "application/json"
          )
            return error(403, "Use Save in the local editor.");
          let body = "";
          req.setEncoding("utf8");
          for await (const chunk of req) {
            body += chunk;
            if (body.length > 500000) return error(413, "Map is too large.");
          }
          const data = JSON.parse(body);
          // Keep the compare and replace synchronous so two saves can't interleave.
          const raw = readFileSync(file, "utf8");
          if (data.version !== version(raw))
            return error(
              409,
              "Map changed on disk. Reload before editing again.",
            );
          const valid = place === "city"
            ? validate(data.plan, JSON.parse(raw))
            : place === "desert"
              ? validateDesert(data.plan)
              : validateMountain(data.plan);
          if (!valid)
            return error(
              400,
              "Invalid map. Check names, points and locked streets.",
            );
          const next = format(data.plan);
          if (next !== raw) {
            const temp = file + "." + randomUUID();
            writeFileSync(temp, next, { flag: "wx" });
            renameSync(temp, file);
            // Drive can request the game before the file watcher sees the rename.
            server.moduleGraph.invalidateAll();
          }
          res.end(version(next));
        } catch {
          error(400, "Could not read or write the map.");
        }
      });
    },
  };
}
