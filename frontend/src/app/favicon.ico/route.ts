export async function GET() {
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect x="8" y="8" width="48" height="48" rx="16" fill="#111112"/>
  <rect x="8.5" y="8.5" width="47" height="47" rx="15.5" fill="none" stroke="rgba(255,255,255,0.18)"/>
  <path d="M22 27.5c0-4.1 3.3-7.5 7.4-7.5h5.2c4.1 0 7.4 3.4 7.4 7.5v2.2c0 4.1-3.3 7.5-7.4 7.5h-4.2l-5.6 5.2v-5.2c-3.4-0.7-5.8-3.8-5.8-7.5v-2.2z"
        fill="#0b0b0c" stroke="rgba(255,255,255,0.18)" stroke-width="1"/>
  <circle cx="27.5" cy="30.5" r="2" fill="rgba(255,255,255,0.92)"/>
  <circle cx="32" cy="30.5" r="2" fill="rgba(255,255,255,0.92)"/>
  <circle cx="36.5" cy="30.5" r="2" fill="rgba(255,255,255,0.92)"/>
</svg>`;

  return new Response(svg, {
    headers: {
      "Content-Type": "image/svg+xml",
      "Cache-Control": "public, max-age=86400"
    }
  });
}

