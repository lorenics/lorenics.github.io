// lorenics.com の受け渡し。
// ほとんどのファイルはここを通らず、そのまま返る。ここを通るのは次の4つだけ。
//   1) .html で終わる住所 … 住所を変えずに、そのまま出す
//   2) 動画 … 途中からの読み込みに答える（iPhone の再生に要る）
//   3) 3Dの形のファイル（.glb）… 縮めて渡す
//   4) 見つからない住所 … 404 を返す

// 動画の大きさ。build.mjs が書き出す（取り出した物には大きさが付いてこないため）
import VIDEO_SIZE from "./videos.json";

const SAME_AS_BEFORE = {
  "Cache-Control": "public, max-age=600",
  "Access-Control-Allow-Origin": "*",
};

const NOT_FOUND = `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>ページが見つかりません</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:"Zen Kaku Gothic New",sans-serif;color:#1c2733;background:#fff}
main{padding:24px;text-align:center}h1{font-size:22px;margin:0 0 12px}p{margin:0 0 20px;line-height:1.8}a{color:#0b57a4}</style></head>
<body><main><h1>ページが見つかりません</h1><p>住所が変わったか、ページがなくなっています。</p><a href="/">トップページへ</a></main></body></html>`;

function notFound(request) {
  return new Response(request.method === "HEAD" ? null : NOT_FOUND, {
    status: 404,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "public, max-age=60" },
  });
}

function withHeaders(res, extra) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries({ ...SAME_AS_BEFORE, ...extra })) out.headers.set(k, v);
  return out;
}

// /ai.html → 中では /ai として取り出し、住所は /ai.html のまま返す
async function page(request, env, url) {
  const inner = new URL(url);
  inner.pathname = url.pathname.endsWith("/index.html")
    ? url.pathname.slice(0, -"index.html".length)
    : url.pathname.slice(0, -".html".length);
  const res = await env.ASSETS.fetch(new Request(inner, request));
  return res.status === 200 || res.status === 304 ? withHeaders(res) : notFound(request);
}

// 「何番目から何番目まで」を読む。読めない書き方は null（全部を返す）、外れた範囲は "out"
export function parseRange(value, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec((value || "").trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  let start, end;
  if (m[1] === "") {
    const tail = Number(m[2]);
    if (tail === 0) return "out";
    start = Math.max(0, size - tail); end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
    if (m[2] !== "" && Number(m[2]) < start) return null;
  }
  return start >= size ? "out" : { start, end };
}

// start 番目から length 個だけ取り出して流す（大きな固まりで読み、計算を少なくする）
function cut(body, start, length) {
  const { readable, writable } = new FixedLengthStream(length);
  const run = async () => {
    const reader = body.getReader({ mode: "byob" });
    const writer = writable.getWriter();
    const BLOCK = 512 * 1024;
    let skip = start, left = length;
    try {
      while (left > 0) {
        const { value, done } = await reader.readAtLeast(BLOCK, new Uint8Array(BLOCK));
        let part = value;
        if (part && part.byteLength) {
          if (skip >= part.byteLength) { skip -= part.byteLength; part = null; }
          else if (skip > 0) { part = part.subarray(skip); skip = 0; }
          if (part) {
            if (part.byteLength > left) part = part.subarray(0, left);
            await writer.write(part);
            left -= part.byteLength;
          }
        }
        if (done) break;
      }
      await writer.close();
      await reader.cancel();
    } catch (e) {
      await writer.abort(e).catch(() => {});
      await reader.cancel(e).catch(() => {});
    }
  };
  run();
  return readable;
}

async function video(request, env, url) {
  const asked = request.headers.get("Range");
  const headers = new Headers(request.headers);
  headers.delete("Range");
  const res = await env.ASSETS.fetch(new Request(url, { method: request.method, headers }));
  if (res.status === 304) return withHeaders(res);
  if (res.status !== 200) return notFound(request);

  const size = VIDEO_SIZE[url.pathname.slice(1)] || 0;
  const ifRange = request.headers.get("If-Range");
  const fresh = !ifRange || ifRange === res.headers.get("ETag");
  const range = asked && size && fresh ? parseRange(asked, size) : null;

  if (range === "out") {
    await res.body?.cancel();
    return new Response(null, { status: 416, headers: { ...SAME_AS_BEFORE, "Content-Range": `bytes */${size}`, "Accept-Ranges": "bytes" } });
  }
  if (!range || !res.body) {
    return withHeaders(res, size ? { "Accept-Ranges": "bytes", "Content-Length": String(size) } : {});
  }

  const length = range.end - range.start + 1;
  const out = new Headers(res.headers);
  for (const [k, v] of Object.entries(SAME_AS_BEFORE)) out.set(k, v);
  out.set("Accept-Ranges", "bytes");
  out.set("Content-Range", `bytes ${range.start}-${range.end}/${size}`);
  out.set("Content-Length", String(length));
  const body = length === size
    ? res.body.pipeThrough(new FixedLengthStream(size))
    : cut(res.body, range.start, length);
  return new Response(body, { status: 206, headers: out });
}

// 3Dの形のファイル（.glb）は、Cloudflare が自動で縮める種類に入っていない。
// build.mjs が縮めておいた物（.glb.br）を、そのまま渡す。縮めた物を読めない相手には、元のまま渡す
async function model(request, env, url) {
  const reads = request.cf?.clientAcceptEncoding || request.headers.get("Accept-Encoding") || "";
  const small = /\bbr\b/.test(reads);
  const inner = new URL(url);
  if (small) inner.pathname += ".br";
  const res = await env.ASSETS.fetch(new Request(inner, request));
  if (res.status !== 200 && res.status !== 304) return notFound(request);
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries({ ...SAME_AS_BEFORE, "Content-Type": "model/gltf-binary", Vary: "Accept-Encoding" })) headers.set(k, v);
  if (small && res.status === 200) headers.set("Content-Encoding", "br");
  return new Response(res.body, { status: res.status, headers, encodeBody: small ? "manual" : "automatic" });
}

async function answer(request, env, url) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  if (url.pathname.endsWith(".html")) return page(request, env, url);
  if (url.pathname.endsWith(".mp4")) return video(request, env, url);
  if (url.pathname.endsWith(".glb")) return model(request, env, url);
  const res = await env.ASSETS.fetch(request);
  return res.status === 404 ? notFound(request) : res;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const res = await answer(request, env, url);
    if (url.hostname === "lorenics.com") return res;
    // lorenics.com でない住所（切り替えの前の試し）で開いた時は、検索に出さない印を付ける
    const headers = new Headers(res.headers);
    headers.set("X-Robots-Tag", "noindex");
    return new Response(res.body, { status: res.status, headers, encodeBody: headers.has("Content-Encoding") ? "manual" : "automatic" });
  },
};
