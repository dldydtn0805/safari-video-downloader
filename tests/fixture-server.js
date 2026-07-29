const http = require("node:http");

const host = "127.0.0.1";
const port = Number(process.env.VIDEO_TRACKER_FIXTURE_PORT || 8765);

const page = `<!doctype html>
<html lang="ko">
  <head>
    <meta charset="utf-8">
    <title>Video Link Tracker Detection Fixture</title>
  </head>
  <body>
    <h1>Video Link Tracker Detection Fixture</h1>
    <video controls muted src="/direct-video"></video>
    <script>
      fetch("/hls-source").then((response) => response.text());
      const request = new XMLHttpRequest();
      request.open("GET", "/dash-source");
      request.send();
    </script>
  </body>
</html>`;

const server = http.createServer((request, response) => {
  if (request.url === "/") {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(page);
    return;
  }
  if (request.url === "/hls-source") {
    response.writeHead(200, {
      "Access-Control-Allow-Origin": "*",
      "Content-Type": "application/vnd.apple.mpegurl",
    });
    response.end("#EXTM3U\n#EXT-X-VERSION:3\n");
    return;
  }
  if (request.url === "/dash-source") {
    response.writeHead(200, {
      "Access-Control-Allow-Origin": "*",
      "Content-Type": "application/dash+xml",
    });
    response.end('<?xml version="1.0"?><MPD></MPD>');
    return;
  }
  if (request.url === "/direct-video") {
    response.writeHead(200, {
      "Access-Control-Allow-Origin": "*",
      "Accept-Ranges": "bytes",
      "Content-Length": "12",
      "Content-Type": "video/mp4",
    });
    response.end(Buffer.from("000000186674797069736F6D", "hex"));
    return;
  }

  response.writeHead(404);
  response.end("Not found");
});

server.listen(port, host, () => {
  console.log(`Video fixture listening at http://${host}:${port}`);
});

process.on("SIGTERM", () => server.close());
