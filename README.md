# ESP Web Flasher

Web app (installabile come app) per **flashare file `.bin`** e fare **monitor seriale** su ESP32 ed ESP8266 via USB, direttamente da Chrome su Android o sul computer. Niente da installare sul PC, niente APK.

## Cosa fa

**Flash**
- Accetta un'immagine unica (`*.merged.bin`) o più file insieme (bootloader, partizioni, `boot_app0`, app).
- Riconosce dal contenuto dei file il chip di destinazione e propone gli indirizzi giusti, compreso il bootloader a `0x0`, `0x1000` o `0x2000` secondo il chip.
- Blocca indirizzi non allineati, file sovrapposti e file compilati per chip diversi.
- Dopo la connessione legge il chip vero e **non scrive nulla** se il firmware è per un altro chip.
- Reset automatico in download (oppure modalità BOOT manuale), scrittura compressa, verifica MD5, riavvio.

**Monitor seriale**
- Baud da 9600 a 2 Mbaud, colori dei log ESP-IDF, orario per riga, invio comandi (LF, CRLF, CR), reset, copia e salvataggio in `.txt`.
- Si ricollega da solo quando la scheda si resetta, va in deep sleep o il cavo viene staccato e riattaccato.
- Si apre da solo dopo il flash per vedere i log di avvio.
- Tiene lo schermo acceso mentre flasha o monitora.

**App**
- Installabile da Chrome (⋮ → «Installa app» / «Aggiungi a schermata Home»).
- Funziona offline dopo il primo avvio (service worker con le librerie in cache).

## Schede e collegamenti

| Collegamento | Esempi | Android ≤ 16 (WebUSB) | Android 17+ / computer (Web Serial) |
|---|---|---|---|
| USB nativa Espressif | XIAO ESP32-C3, C6, S3 (porta «USB»), H2, C5, P4 | sì | sì |
| USB nativa OTG | ESP32-S2, S3 con TinyUSB | sì, in modalità BOOT manuale | sì, in modalità BOOT manuale |
| CH9102 / CH343 | molte devkit recenti | sì | sì |
| CP2102 / CP2104 | DevKitC, NodeMCU-32S | sì (driver incluso) | se il sistema ha il driver |
| CH340 / CH341 | Wemos D1 mini, cloni | sì (driver di esptool-js) | se il sistema ha il driver |
| FTDI | vecchie schede | no | sì su computer |

Chip: ESP32, S2, S3, C2, C3, C5, C6, C61, H2, P4, ESP8266.

## Pubblicarla con GitHub Pages

WebUSB e Web Serial funzionano solo in HTTPS (o su `localhost`).

1. Settings → Pages → Source: **Deploy from a branch** → `main` / `(root)` → Save.
2. Dopo un minuto apri `https://<utente>.github.io/esp-web-flasher/` in Chrome.

> GitHub Pages su una repo **privata** richiede un piano a pagamento (Pro, Team o Enterprise). Con il piano gratuito: rendi pubblica la repo (non contiene segreti), oppure collega la repo privata a Cloudflare Pages o Netlify, che la pubblicano gratis.

## Provarla in locale

```bash
python3 -m http.server 8000
# poi apri http://localhost:8000 in Chrome
```

## Struttura

```
index.html              pagina
css/style.css           stile (chiaro e scuro)
js/app.js               interfaccia: dispositivo, file, flash, monitor
js/chips.js             tabella chip, analisi dei .bin, controlli sugli indirizzi
js/ports.js             scelta della porta, WebUSB o Web Serial, riconnessione
js/drivers/cp210x.js    driver WebUSB per Silicon Labs CP210x
js/flasher.js           flash con esptool-js
js/monitor.js           monitor seriale
js/libs.js              librerie da jsDelivr (versioni fissate)
sw.js                   cache offline
manifest.webmanifest    installazione come app
```

Librerie: [esptool-js](https://github.com/espressif/esptool-js) 0.7.1 (Espressif, Apache-2.0), [web-serial-polyfill](https://github.com/google/web-serial-polyfill) 1.0.15 (Google, Apache-2.0), [spark-md5](https://github.com/satazor/js-spark-md5) 3.0.2.

**Dopo ogni modifica** cambia `VERSION` in `sw.js`, altrimenti chi ha l'app installata continua a vedere la versione in cache.

## Note

- Su Android Chrome nasconde la versione del sistema nello user agent: la pagina la legge con le User-Agent Client Hints e su Android 17+ usa Web Serial, altrimenti WebUSB. Si può forzare in «Collegamento».
- Se il reset automatico non funziona (firmware che usa i pin USB, S2/TinyUSB, convertitori senza circuito di reset): tieni BOOT, premi RESET, rilascia BOOT e spunta «La scheda è già in modalità BOOT».

## Stato

Prima versione. Logica di analisi dei file, driver CP210x e monitor provati con dispositivi simulati. Da verificare sulle schede vere: XIAO ESP32-C3 via WebUSB e via Web Serial su Android 17, CP2102 e CH340 via WebUSB.
