// A stand-in for 플로우, for building and testing the photo agent without a key. It answers the way 플로우's documentation
// says 플로우 does (api.flow.team/docs, read 2026-12-25). What the documentation leaves open is assumed, and has to be
// checked against the real thing: a post's attachments look like a comment's, the newest posts come first (or last: `oldestFirst`), times are
// Korean time, `lastCursor` is the next page to ask for, and a photo's address works without the key but not for long.
// Used by src/agent/flow.test.ts and in-the-admin/check-agent.ts, or by hand:
//   node tools/flow_standin.mjs     serves http://127.0.0.1:4392 (key: standin-key); Enter adds a post with three photos
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";

const stamp = date => new Date(date.getTime() + 9 * 3600_000).toISOString().replace(/\D/g, "").slice(0, 14);

export async function startFlow({ port = 0, key = "standin-key" } = {}) {
  let nextId = 5000, tokens = 0;
  const id = () => String(nextId++);
  const state = {
    /** ok, busy (429), down (500), drop (the line goes dead), badKey (401) or login (a web page where a photo should be) */
    mode: "ok",
    retryAfter: "7",
    oldestFirst: false,
    requests: /** @type {string[]} */ ([]),
    projects: [{ projectId: "101", title: "시험 현장 가", posts: [] }, { projectId: "102", title: "시험 현장 나", posts: [] }],
    forbidden: new Set(),   // attachment numbers whose download always fails
    closedComments: new Set(),   // posts whose comments, and comments whose further replies, this account may not read
    files: new Map(),   // attachment number → { name, bytes, token }
    /** Photos and files are { name, bytes }; the answer holds what the post was given, numbers included. */
    attach: (/** @type {{ name: string; bytes: Buffer }[]} */ list) => /** @type {string[]} */ (list.map(({ name, bytes }) => { const attachId = id(); state.files.set(attachId, { name, bytes }); return attachId; })),
    addPost(projectId, images, { at = new Date(), files = /** @type {{ name: string; bytes: Buffer }[]} */ ([]) } = {}) {
      const post = { postId: id(), at, images: state.attach(images), files: state.attach(files), comments: [] };
      state.projects.find(p => p.projectId === projectId).posts.push(post);
      return post;
    },
    addComment(post, images, { at = new Date(), replies = /** @type {{ name: string; bytes: Buffer }[][]} */ ([]), repliedAt = at } = {}) {
      const comment = { commentId: id(), at, images: state.attach(images), replies: replies.map(r => ({ replyId: id(), at: repliedAt, images: state.attach(r) })) };
      post.comments.push(comment);
      return comment;
    },
  };

  const attachments = ids => ids.filter(a => state.files.has(a)).map(attachId => {
    const file = state.files.get(attachId);
    file.token = String(++tokens);   // the address given last is the only one that works
    return { attachId, fileName: file.name, fileSize: file.bytes.length, attachUrl: `${url}/FLOW_DOWNLOAD_R001.act?id=${attachId}&RAND_KEY=${file.token}` };
  });
  const page = (list, cursor, size) => {
    const more = (cursor + 1) * size < list.length;
    return { items: list.slice(cursor * size, (cursor + 1) * size), hasNext: more, lastCursor: more ? cursor + 1 : -1 };
  };

  const server = http.createServer((req, res) => {
    const { pathname, searchParams: q } = new URL(req.url, "http://x");
    state.requests.push(`${req.method} ${pathname}`);
    const send = (code, body, headers = {}) => { res.writeHead(code, { "Content-Type": "application/json", ...headers }); res.end(JSON.stringify(body)); };
    const ok = data => send(200, { response: { success: true, code: 200, message: "success", data } });
    const fail = (code, name, headers) => send(code, { response: { success: false, code, message: "error", error: { code: name, message: name } } }, headers);

    if (state.mode === "drop") return req.socket.destroy();
    if (state.mode === "down") return fail(500, "INTERNAL_ERROR");
    if (state.mode === "busy") return fail(429, "RATE_LIMITED", { "Retry-After": state.retryAfter });
    if (pathname === "/FLOW_DOWNLOAD_R001.act") {
      const file = state.files.get(q.get("id"));
      if (req.headers["x-flow-api-key"]) return fail(400, "KEY_SENT_TO_DOWNLOAD");
      if (state.mode === "login") { res.writeHead(200, { "Content-Type": "text/html" }); return res.end("<html>로그인</html>"); }
      if (!file) return fail(404, "NOT_FOUND");
      if (state.forbidden.has(q.get("id")) || file.token !== q.get("RAND_KEY")) return fail(403, "EXPIRED");
      res.writeHead(200, { "Content-Type": "application/octet-stream" });
      return res.end(file.bytes);
    }
    if (state.mode === "badKey" || req.headers["x-flow-api-key"] !== key) return fail(401, "UNAUTHORIZED_ERROR");
    if (req.method !== "GET") return fail(405, "NOT_ALLOWED");

    if (pathname === "/user/projects/participants") return ok({ projects: state.projects.map(({ projectId, title }) => ({ projectId, title, projectUrl: `https://flow.team/main.act?projectId=${projectId}` })) });
    let match = pathname.match(/^\/user\/posts\/projects\/(\d+)$/);
    if (match) {
      const project = state.projects.find(p => p.projectId === match[1]);
      if (!project) return fail(404, "NOT_FOUND");
      const { items, ...rest } = page([...project.posts].sort((a, b) => (state.oldestFirst ? a.at - b.at : b.at - a.at)), Number(q.get("cursor") ?? 0), Number(q.get("pageSize") ?? 20));
      return ok({ projectId: project.projectId, ...rest, posts: items.map(p => ({ projectId: project.projectId, postId: p.postId, title: "시험 글", registerName: "시험", registeredDateTime: stamp(p.at), remarkCount: String(p.comments.length) })) });
    }
    match = pathname.match(/^\/user\/(posts|comments)\/(\d+)(?:\/replies\/(\d+))?$/);
    const post = match && state.projects.flatMap(p => p.posts).find(p => p.postId === match[2]);
    if (!post) return fail(404, "NOT_FOUND");
    if (match[1] === "posts") return ok({ postId: post.postId, title: "시험 글", content: "", registeredDateTime: stamp(post.at), imageAttachments: attachments(post.images), attachments: attachments(post.files) });
    const reply = r => ({ replyId: r.replyId, contents: "", registeredDateTime: stamp(r.at), attachments: attachments(r.images) });
    if (match[3]) {
      if (state.closedComments.has(match[3])) return fail(403, "FORBIDDEN");
      const { items, ...rest } = page(post.comments.find(c => c.commentId === match[3])?.replies ?? [], Number(q.get("cursor") ?? 0), Number(q.get("size") ?? 20));
      return ok({ ...rest, replies: items.map(reply) });
    }
    if (state.closedComments.has(post.postId)) return fail(403, "FORBIDDEN");
    const { items, ...rest } = page(post.comments, Number(q.get("cursor") ?? 0), Number(q.get("size") ?? 20));
    return ok({ ...rest, comments: items.map(c => ({
      postId: post.postId, commentId: c.commentId, contents: "", registeredDateTime: stamp(c.at), attachments: attachments(c.images),
      ...(q.get("replyYn") === "Y" ? { replies: c.replies.slice(0, 10).map(reply), replyHasNext: c.replies.length > 10 } : {}),
    })) });
  });
  await new Promise(resolve => server.listen(port, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { url, state, close: () => { server.closeAllConnections(); server.close(); } };
}

if (process.argv[1] === import.meta.filename) {
  const root = path.resolve(import.meta.dirname, ".."), list = path.join(root, "_agent-test/queue.json");
  // Without the test photos, the one tiny photo in this folder, made different each time by a number at its end.
  const tiny = readFileSync(path.join(import.meta.dirname, "tiny.heic"));
  const queue = existsSync(list) ? JSON.parse(readFileSync(list, "utf8")).map(x => ({ ext: path.extname(x.path), read: () => readFileSync(path.join(root, x.path)) }))
    : Array.from({ length: 300 }, (_, i) => ({ ext: ".heic", read: () => Buffer.concat([tiny, Buffer.from(String(i))]) }));
  const { url, state } = await startFlow({ port: 4392 });
  let used = 0;
  const post = (projectId, at) => state.addPost(projectId, queue.slice(used, used += 3).map((x, i) => ({ name: `사진${i + 1}${x.ext}`, bytes: x.read() })), { at });
  post("101", new Date(Date.now() - 86400_000));
  post("102", new Date(Date.now() - 86400_000));
  console.log(`stand-in for 플로우 at ${url}. To read it: FLOW_URL=${url} FLOW_API_KEY=standin-key npm run check-flow. Press Enter to add a post to 시험 현장 가.`);
  process.stdin.on("data", () => { post("101", new Date()); console.log(`added a post with 3 photos (requests so far: ${state.requests.length})`); });
}
