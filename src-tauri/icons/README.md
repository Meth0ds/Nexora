# Iconos de Nexora

Todos los iconos salen del mismo dibujo, definido en
`scripts/generate-icons.mjs`: una N de un solo trazo —el hilo del saldo— y el
punto que marca el saldo de hoy.

```sh
node scripts/generate-icons.mjs
```

El guion escribe `public/mark.svg`, `public/mark-light.svg` (sin azulejo, para
fondos oscuros), `public/app-icon.png` y los archivos de esta carpeta. En los
tamaños pequeños el símbolo ocupa más superficie para que siga siendo legible.
`icon.icns` necesita macOS porque usa `iconutil`. Los archivos se versionan para
que la compilación no dependa de ejecutar el guion en cada equipo.
