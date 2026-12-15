// OPTIONAL relay only. The game runs fully static on GitHub Pages via PeerJS.
// This tiny server exists for self-hosting if wanted later. It holds no game state;
// browsers connect peer-to-peer after signaling. Not needed to play.
import http from 'node:http';
const port = Number(process.env.PORT || 8732);
const s = http.createServer((req, res) => {
  if (req.url === '/health') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true })); return; }
  res.writeHead(200, { 'content-type': 'text/plain' }); res.end('Voidshard optional relay. Static client does not need this server.\n');
});
s.listen(port, () => console.log(`voidshard optional relay on :${port}`));
