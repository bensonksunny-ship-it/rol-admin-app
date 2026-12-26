const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** A4 sheet with a government ID card image. Returns false when the window was blocked. */
export function openIdCardPrint(imageUrl, name) {
  const win = window.open('', '_blank', 'width=900,height=900')
  if (!win) return false
  win.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Government ID — ${esc(name)}</title>
<style>@page{size:A4;margin:15mm}body{font-family:'Segoe UI',Arial,sans-serif;margin:0;color:#0f172a}
p{font-size:13px;font-weight:700;margin:0 0 8mm}img{display:block;max-width:100%;max-height:235mm}</style></head><body>
<p>Government ID — ${esc(name)}</p><img src="${esc(imageUrl)}" alt="">
<script>window.onload=function(){window.print()}</script></body></html>`)
  win.document.close()
  return true
}
