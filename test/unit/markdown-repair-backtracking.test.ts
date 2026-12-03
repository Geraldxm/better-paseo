/**
 * The streamed tail's formula checks look past quote and list markers
 * (`> $$`, `- \[`). Written as a regular expression that repeats optional
 * blanks around optional markers, that check backtracked exponentially: the
 * 66 characters of `-    ` x 13 + `x` took seconds, on the render path of
 * every streaming reply. The inputs run in a child process with a deadline,
 * so a regression fails here instead of hanging the suite.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../..");

const UNITS = ["-    ", ">  ", "1.   ", "- > ", "*\t", "> -  "];
const REPEATS = [13, 20, 40, 2000];

describe("streamed tail behind quote and list markers", () => {
  it("returns at once on long runs of markers and blanks", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "bp-repair-"));
    const bundle = await build({
      absWorkingDir: root, entryPoints: ["client/components/markdown/repair.ts"], bundle: true,
      platform: "node", format: "esm", write: false, logLevel: "silent",
    });
    writeFileSync(path.join(dir, "repair.mjs"), bundle.outputFiles[0]!.text);
    writeFileSync(path.join(dir, "run.mjs"), `
      import { repairTail } from "./repair.mjs";
      const units = ${JSON.stringify(UNITS)};
      const out = [];
      for (const repeat of ${JSON.stringify(REPEATS)}) for (const unit of units) for (const end of ["x", "$$", "$"]) {
        const input = unit.repeat(repeat) + end;
        const started = performance.now();
        const output = repairTail(input);
        out.push({ unit, repeat, end, same: output === input, held: input.startsWith(output), ms: performance.now() - started });
      }
      console.log(JSON.stringify(out));
    `);
    const child = spawnSync(process.execPath, [path.join(dir, "run.mjs")], { encoding: "utf8", timeout: 20_000 });
    expect(child.error, "the child ran past its deadline").toBeUndefined();
    expect(child.status, child.stderr).toBe(0);
    const results = JSON.parse(child.stdout) as Array<{ unit: string; repeat: number; end: string; same: boolean; held: boolean; ms: number }>;
    expect(results).toHaveLength(UNITS.length * REPEATS.length * 3);
    for (const result of results) {
      // No formula: the text comes back as written. `$$` or a lone `$` behind the markers is held back.
      if (result.end === "x") expect(result.same, JSON.stringify(result)).toBe(true);
      else expect(result.held, JSON.stringify(result)).toBe(true);
      expect(result.ms, JSON.stringify(result)).toBeLessThan(250);
    }
  }, 60_000);
});
