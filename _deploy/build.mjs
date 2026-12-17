// 公開用の一式（_deploy/dist）を、コミット済みの中身だけから作る。
// 今までの公開と同じ決まり：「_」や「.」で始まる名前のフォルダとファイルは出さない。
// 書きかけ（コミットしていないファイル）も出さない。
// 使い方: node _deploy/build.mjs
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const out = join(here, "dist");

const git = (args, input) =>
  execFileSync("git", ["-C", root, ...args], { input, maxBuffer: 1 << 30 });

// 公開に出さない名前
const hidden = (p) =>
  p.split("/").some((s) => /^[_.#]/.test(s) || s.endsWith("~")) || p === "CNAME";
// 紛れていたら公開を止める種類（社内の書き物・道具・鍵）
const stop = /\.(md|py|ps1|sh|bat|cmd|env|toml|ya?ml|sql|log|key|pem|pfx|docx?|eml|msg)$/i;
// 外の部品（vendor の中）に付いてきた説明だけは、部品と一緒に出す
const partNote = /(^|\/)vendor\/.*\.md$/i;

const rows = git(["ls-tree", "-r", "-z", "HEAD"])
  .toString("utf8").split("\0").filter(Boolean)
  .map((l) => { const [meta, path] = l.split("\t"); const [mode, type, sha] = meta.split(" "); return { mode, type, sha, path }; })
  .filter((r) => !hidden(r.path));

const bad = rows.filter((r) => (stop.test(r.path) && !partNote.test(r.path)) || r.type !== "blob" || r.mode === "120000");
if (bad.length) {
  console.error("公開を止めました。公開の中に、社内の書き物か道具が入っています（_docs か _tools へ移してください）:");
  for (const r of bad) console.error("  " + r.path);
  process.exit(1);
}
if (!rows.some((r) => r.path === "index.html")) {
  console.error("公開を止めました。トップのページ（index.html）がありません。");
  process.exit(1);
}

// 中身をそのまま取り出す（改行も変えない）
const cat = spawnSync("git", ["-C", root, "cat-file", "--batch"], {
  input: rows.map((r) => r.sha).join("\n") + "\n", maxBuffer: 1 << 30,
});
if (cat.status !== 0) { console.error(String(cat.stderr)); process.exit(1); }

mkdirSync(out, { recursive: true });
let at = 0, total = 0, biggest = { n: 0, path: "" };
const packed = []; // 縮めた写し（3Dの形のファイルは、Cloudflare が自動で縮めないため）
for (const r of rows) {
  const nl = cat.stdout.indexOf(10, at);
  const size = Number(cat.stdout.subarray(at, nl).toString().split(" ")[2]);
  const body = cat.stdout.subarray(nl + 1, nl + 1 + size);
  at = nl + 1 + size + 1;
  const to = join(out, r.path);
  mkdirSync(dirname(to), { recursive: true });
  writeFileSync(to, body);
  if (/\.glb$/i.test(r.path)) {
    writeFileSync(to + ".br", brotliCompressSync(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_LGWIN]: 24 } }));
    packed.push(r.path + ".br");
  }
  total += size;
  if (size > biggest.n) biggest = { n: size, path: r.path };
}
if (biggest.n > 25 * 1024 * 1024) {
  console.error(`公開を止めました。1本25MBの上限を超えています: ${biggest.path}`);
  process.exit(1);
}

// 今までの公開と同じ返し方にする（10分の控え・ほかのサイトからの読み込みの許可）。
// 切り替えの前の試しの住所で開いた時だけ、検索に出さない印を付ける
writeFileSync(join(out, "_headers"),
  "/*\n  Cache-Control: public, max-age=600\n  Access-Control-Allow-Origin: *\n\n"
  + "https://shiken.lorenics.com/*\n  X-Robots-Tag: noindex\n");

// 前に作った一式に残っている、今は要らないファイルだけを1本ずつ片付ける（dist の中だけ）
const keep = new Set(rows.map((r) => r.path).concat("_headers", packed));
for (const e of readdirSync(out, { recursive: true, withFileTypes: true })) {
  if (e.isDirectory()) continue;
  const full = join(e.parentPath, e.name);
  if (!keep.has(relative(out, full).split(sep).join("/"))) unlinkSync(full);
}

// 動画の大きさを書き出す（受け渡しの仕組みが、途中からの読み込みに答えるのに使う）
const videos = {};
for (const r of rows) if (/\.mp4$/i.test(r.path)) videos[r.path] = Number(git(["cat-file", "-s", r.sha]).toString());
writeFileSync(join(here, "videos.json"), JSON.stringify(videos, null, 1) + "\n");

const commit = git(["rev-parse", "--short", "HEAD"]).toString().trim();
console.log(`公開用の一式: ${rows.length}本・${(total / 1e6).toFixed(1)}MB・コミット ${commit}`);
