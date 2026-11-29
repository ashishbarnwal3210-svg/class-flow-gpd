export default function handler(req, res) {
  res.writeHead(303, { Location: '/upload?shared=1' });
  res.end();
}
