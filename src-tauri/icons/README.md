# Iconos de Nexora

`icon.icns` se genera desde `public/mark.svg`, la versión vectorial del icono
existente (el PNG original solo tiene 512 px). Rasterizar el SVG a 1024 px
evita el upscaling borroso del PNG. El `.icns` resultante se versiona para que
el build de macOS no dependa de ejecutar este script en cada máquina.

En macOS:

```sh
node scripts/generate-macos-icon.mjs
```

El script crea `icon-1024.png`, un `icon.iconset` con todos los tamaños que
espera macOS —incluidos `icon_16x16@2x.png`, `icon_32x32@2x.png`,
`icon_128x128@2x.png`, `icon_256x256@2x.png` y `icon_512x512@2x.png`— y
empaqueta el resultado con `iconutil` en `icon.icns`.
