"""Gera os icones 16/48/128 a partir do logo LDPS.

A imagem original JA tem alfa transparente: o cinza do preview era o fundo do
visualizador, nao pixels pretos. Aqui nao mexemos em cor nenhuma - so recortamos,
centralizamos e reduzimos.
"""
import os
from PIL import Image

BASE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(BASE, "Picsart_26-10-26_23-01-00-173.png")

img = Image.open(SRC).convert("RGBA")
print("original:", img.size)

# recorta pela area realmente visivel (alfa > 10, ignorando o veu de alfa baixo)
a = img.split()[3]
mask = a.point(lambda v: 255 if v > 10 else 0)
bb = mask.getbbox()
logo = img.crop(bb)
# zera o veu residual: alfa baixo vira 0, para nao escurecer o icone
px = logo.load()
for y in range(logo.height):
    for x in range(logo.width):
        r, g, b, al = px[x, y]
        if al <= 10:
            px[x, y] = (r, g, b, 0)
lw, lh = logo.size
print("recorte do logo:", bb, "->", logo.size)

# quadrado, com 5% de respiro, sem distorcer
side = max(lw, lh)
pad = int(side * 0.05)
canvas = Image.new("RGBA", (side + pad * 2, side + pad * 2), (0, 0, 0, 0))
canvas.paste(logo, ((canvas.width - lw) // 2, (canvas.height - lh) // 2), logo)

for size in (16, 48, 128):
    out = canvas.resize((size, size), Image.LANCZOS)
    path = os.path.join(BASE, f"icon{size}.png")
    out.save(path, "PNG", optimize=True)
    print(f"icon{size}.png {size}x{size} {os.path.getsize(path)} bytes")

canvas.resize((256, 256), Image.LANCZOS).save(os.path.join(BASE, "preview256.png"), "PNG")
print("preview256.png gerado (fundo transparente)")
