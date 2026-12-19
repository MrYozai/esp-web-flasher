# ESP Web Flasher

**Flash di firmware e monitor seriale per ESP32 ed ESP8266, dal browser.** Colleghi la scheda al telefono o al computer con un cavo USB, scegli il file `.bin` e lo scrivi. Non servono Arduino IDE, PlatformIO, Python o driver.

### 👉 [Apri l'app: mryozai.github.io/esp-web-flasher](https://mryozai.github.io/esp-web-flasher/)

<p>
  <img src="docs/screenshot-flash.png" alt="Scheda riconosciuta da sola: XIAO ESP32-C3 con chip, flash, cristallo e MAC; firmware compatibile pronto da flashare" width="300">
  &nbsp;
  <img src="docs/screenshot-monitor.png" alt="Monitor con grafico live di temperatura e umidità stampate dalla scheda" width="300">
</p>

<sub>Schermate con dati di esempio.</sub>

---

## Funzioni

**Riconoscimento automatico**
- **Plug and play**: dopo il primo permesso, appena colleghi la scheda la app la trova e la legge da sola, senza toccare nulla.
- Legge dal bootloader **chip, revisione, funzioni (Wi-Fi, BLE…), cristallo, MAC e dimensione della flash**, e propone il modello probabile (es. «Seeed XIAO ESP32-C3, C3 SuperMini o simili»).
- **Velocità di scrittura automatica** in base al convertitore USB della scheda (921600 per CP2102/CH9102, 460800 per CH340, nessuna per la USB nativa).
- **Velocità del monitor automatica**: ascolta a ogni baud e sceglie quello in cui il testo è leggibile; se la scheda tace, la riavvia e riprova saltando il banner della ROM.

**Flash**
- Un'immagine unica (`*.merged.bin`) oppure più file insieme: bootloader, partizioni, `boot_app0`, app.
- Legge dal contenuto di ogni file il **chip di destinazione** e propone gli **indirizzi giusti**, bootloader compreso (`0x0`, `0x1000` o `0x2000` a seconda del chip).
- Blocca prima di iniziare: indirizzi non allineati, file sovrapposti, file per un chip diverso da quello collegato, firmware più grande della flash della scheda.
- Fasi visibili (connessione, copia NVS, cancellazione, scrittura, verifica MD5, riavvio) con percentuale, velocità e tempo rimanente.
- **Ultimo firmware salvato** nel browser: si riflasha con un tocco, comodo mentre sviluppi.

**Pacchetti firmware e configurazione**
- **Pacchetti con più file**, anche in `.zip`: gli indirizzi scritti nei nomi (`0x20000_firmware.bin`, `app@0x10000.bin`) vengono usati così come sono.
- Legge la **tabella delle partizioni** (del pacchetto o della scheda): propone gli indirizzi di otadata e app, avvisa se un'app non va all'inizio di una partizione app o non ci entra.
- **Conserva la configurazione (NVS)**: prima di scrivere ne salva una copia; se l'immagine unica o «Cancella tutta la flash» la sovrascriverebbero, la rimette al suo posto. Se la copia non riesce, non scrive niente.
- La copia resta in **Configurazione salvata**: si scarica come `nvs_backup_<MAC>.bin` o si ripristina con un tocco.
- Controlla i file con **`SHA256SUMS.txt`** e blocca quelli che non corrispondono; mette da parte il file per l'OTA identico all'app e ignora script e documenti.
- Un **pacchetto nuovo sostituisce quello di prima**, checksum compresi; un file singolo prende il posto della sua versione vecchia.
- Legge la **versione del firmware** dentro i file e quella che gira sulla scheda: «Aggiornamento: 2.0.0 → 2.0.1», avvisa se torni indietro o se stai scrivendo un altro progetto.

**Monitor seriale smart**
- Colori dei log ESP-IDF, contatori e **filtri per errori e avvisi** (formati ESP-IDF e Arduino).
- **Rilevamento crash**: Guru Meditation, abort, watchdog, brownout, stack overflow, eccezioni ESP8266, con avviso in evidenza.
- **Motivo dell'ultimo riavvio** in chiaro (accensione, watchdog, deep sleep, brownout…).
- **Grafico live** dei numeri stampati dalla scheda (`temp=23.4`, `Z: 512`, oppure `12 34 56` come il Serial Plotter di Arduino).
- Avviso se il testo diventa illeggibile (baud sbagliato) con pulsante per rilevarlo di nuovo.
- Riconnessione automatica dopo reset, deep sleep o cavo staccato; invio comandi; orario per riga; copia e salvataggio in `.txt`.

**App**
- Interfaccia scura in stile HUD: chip animato che mostra scansione, collegamento e avanzamento del flash, pannelli in vetro, luci al neon. Ergonomia Material Design 3 (barra in basso, switch, ripple).
- Si installa sulla schermata Home da Chrome e **funziona offline** dopo il primo avvio. Vibrazione su riconoscimento, fine flash ed errori.
- **Nessun dato lascia il dispositivo**: i `.bin` vengono letti in locale, non c'è un server.

## Compatibilità

### Browser e sistemi

| | Supporto |
|---|---|
| Chrome su Android 17 o successivi | ✅ con Web Serial |
| Chrome su Android fino al 16 | ✅ con WebUSB e i driver inclusi |
| Chrome, Edge o Opera su Windows, macOS, Linux, ChromeOS | ✅ con Web Serial |
| Firefox, Safari, iPhone e iPad | ❌ al momento senza accesso alla USB dal browser |
| Browser interni di altre app (Telegram, Instagram…) | ❌ apri il link in Chrome |

La pagina sceglie il metodo da sola. Si può forzare in **Altro → Collegamento**.

### Chip

ESP32 · ESP32-S2 · ESP32-S3 · ESP32-C2 · ESP32-C3 · ESP32-C5 · ESP32-C6 · ESP32-C61 · ESP32-H2 · ESP32-P4 · ESP8266

### Collegamento USB della scheda

| Collegamento | Schede tipiche | Android ≤ 16 (WebUSB) | Android 17+ e computer (Web Serial) |
|---|---|---|---|
| USB nativa Espressif | XIAO ESP32-C3/C6/S3, C3/C6 SuperMini, S3 porta «USB» | ✅ | ✅ |
| USB OTG nativa | ESP32-S2, S3 con firmware TinyUSB | ✅ con BOOT manuale | ✅ con BOOT manuale |
| CH9102, CH343 | molte devkit recenti | ✅ | ✅ |
| CP2102, CP2104 | ESP32 DevKitC, NodeMCU-32S | ✅ driver incluso | ✅ se il sistema ha il driver |
| CH340, CH341 | Wemos D1 mini, NodeMCU v3, cloni | ✅ driver di esptool-js | ✅ se il sistema ha il driver |
| FTDI | schede più vecchie | ❌ | ✅ su computer |

## Come si usa

1. Collega la scheda con un cavo USB **che porti i dati**. Sul telefono va bene un cavo USB-C ↔ USB-C, o un adattatore OTG.
2. Tocca **Tocca per scegliere i file .bin** e seleziona il firmware: un `.bin`, tutti i file di un pacchetto o il suo `.zip`. Controlla chip e indirizzi proposti.
3. Tocca **Flash**, scegli la scheda dall'elenco e consenti l'accesso.
4. Al termine la scheda riparte e si apre il monitor.

Per il solo monitor: sezione **Monitor** → **Collega**. Metodo di collegamento, aiuto e indirizzi sono nella sezione **Altro**.

### Quali file caricare

| Strumento | File da usare |
|---|---|
| Arduino IDE 2 | *Sketch → Export Compiled Binary*, poi `nome.ino.merged.bin` (tutto in uno), oppure `nome.ino.bin` a `0x10000` per aggiornare solo l'app |
| PlatformIO | `.pio/build/<env>/firmware.bin` a `0x10000`, più `bootloader.bin` e `partitions.bin` per un flash completo |
| ESP-IDF | `build/<progetto>.bin`, `build/bootloader/bootloader.bin`, `build/partition_table/partition-table.bin`, oppure un'unica immagine creata con `esptool.py merge_bin` |
| ESPHome | il file `.factory.bin` per il primo flash |

### Indirizzi

| File | Indirizzo |
|---|---|
| Immagine unica (merged / factory) | `0x0` su tutti i chip |
| Bootloader | `0x0` per C2, C3, C6, C61, H2, S3, ESP8266 · `0x1000` per ESP32, S2 · `0x2000` per C5, P4 |
| Tabella partizioni | `0x8000` |
| `boot_app0.bin` (Arduino) | `0xE000` |
| App | `0x10000` |

Gli indirizzi sono proposti in automatico: di solito non serve toccarli.

### Grafico

Il monitor riconosce i numeri nelle righe che la scheda stampa e li mostra nella vista **Grafico**, una serie per nome:

```cpp
Serial.printf("temp=%.1f hum=%d\n", t, h);   // due serie: temp e hum
Serial.println(String(a) + " " + b);            // stile Serial Plotter: v1 e v2
ESP_LOGI(TAG, "Z: %.1f", impedenza);           // anche dentro i log ESP-IDF
```

## Risoluzione dei problemi

| Problema | Soluzione |
|---|---|
| «La scheda non risponde» | Tieni premuto **BOOT**, premi e rilascia **RESET**, rilascia BOOT. Attiva *Scheda già in modalità BOOT* e riprova. |
| La scheda non compare nell'elenco | Prova un altro cavo (molti cavi portano solo la corrente). Attiva *Mostra tutti i dispositivi* in **Altro**. |
| ESP32-S2 o S3 con TinyUSB | In BOOT la scheda ricompare come un dispositivo nuovo: tocca **Cambia** e sceglila di nuovo. |
| Reset automatico che non funziona | Succede se il firmware usa i pin USB (GPIO18/19 sul C3) come I/O, o se la scheda non ha il circuito di reset: usa BOOT. |
| Su Android 17 non vede la scheda | Prova **Altro → Metodo → WebUSB**. |
| «Browser senza accesso USB» | Apri il link in Chrome, non nel browser interno di un'altra app. |
| Verifica MD5 fallita | Riprova con *Cancella tutta la flash prima*. Se ricapita, prova un cavo più corto o una porta diversa. |

Non hai risolto? [Apri una segnalazione](https://github.com/MrYozai/esp-web-flasher/issues/new/choose) con il log (pulsante *Copia log*).

## Installare come app

In Chrome: menu ⋮ → **Installa app** (oppure *Aggiungi a schermata Home*). Si apre a schermo intero e, dopo il primo avvio con internet, funziona anche offline.

## Sviluppo

È un sito statico, senza build e senza dipendenze da installare.

```bash
git clone https://github.com/MrYozai/esp-web-flasher.git
cd esp-web-flasher
python3 -m http.server 8000
# apri http://localhost:8000 in Chrome (localhost conta come HTTPS)
```

```
index.html              pagina
css/style.css           stile HUD scuro (vetro, neon) con ergonomia Material 3
js/app.js               interfaccia: dispositivo, file, flash, monitor
js/chips.js             tabella dei chip, analisi dei .bin, controlli sugli indirizzi
js/ports.js             scelta della porta, WebUSB o Web Serial, riconnessione
js/drivers/cp210x.js    driver WebUSB per Silicon Labs CP210x
js/flasher.js           flash con esptool-js
js/monitor.js           monitor seriale e rilevamento automatico del baud
js/detect.js            lettura della scheda dal bootloader, ipotesi sul modello, velocità automatica
js/logparse.js          livelli di log, crash, motivi di riavvio, numeri da graficare
js/plot.js              grafico live su canvas
js/history.js           ultimo firmware in IndexedDB
js/libs.js              librerie caricate da jsDelivr (versioni fissate)
sw.js                   cache per l'uso offline
manifest.webmanifest    installazione come app
```

- **Ad ogni modifica** cambia `VERSION` in `sw.js`, altrimenti chi ha l'app installata resta sulla versione in cache.
- **Nuovo chip**: aggiungi una riga a `CHIPS` in `js/chips.js` con l'id dell'immagine e l'indirizzo del bootloader.
- **Nuovo convertitore USB**: scrivi un driver in `js/drivers/` con l'interfaccia di una `SerialPort` di Web Serial (`open`, `close`, `getInfo`, `setSignals`, `readable`, `writable`) e collegalo in `driverFor()` dentro `js/ports.js`.
- **Pubblicazione**: GitHub Pages dal branch `main`, cartella principale.

### Come funziona

- Il protocollo del bootloader ROM è quello di [esptool-js](https://github.com/espressif/esptool-js) di Espressif.
- Su Android fino al 16 Chrome non ha Web Serial per la USB, ma ha WebUSB. La pagina si collega direttamente alla periferica USB: le seriali USB standard (USB nativa Espressif, CH9102, CH343) con [web-serial-polyfill](https://github.com/google/web-serial-polyfill), il CP210x con un driver incluso, il CH340 con il driver di esptool-js.
- Su Android 17 e sui computer usa Web Serial. Chrome nasconde la versione di Android nello user agent, quindi la pagina la legge con le User-Agent Client Hints.

## Crediti e licenza

- [esptool-js](https://github.com/espressif/esptool-js): Espressif Systems, Apache-2.0
- [web-serial-polyfill](https://github.com/google/web-serial-polyfill): Google, Apache-2.0
- [spark-md5](https://github.com/satazor/js-spark-md5): André Cruz, WTFPL / MIT

Codice di questo progetto rilasciato con licenza [MIT](LICENSE).

---

### In English

**ESP Web Flasher** flashes `.bin` firmware and provides a smart serial monitor for ESP32-family chips and ESP8266, straight from Chrome on Android or desktop, over USB. It recognises the board on plug-in (chip, revision, flash size, MAC), picks flashing and monitor baud rates by itself, checks images against the connected chip and flash size, highlights crashes and log levels, plots printed values live, and includes WebUSB drivers (CDC, CP210x, CH34x) for Android versions without Web Serial. Installable as a PWA, works offline, nothing leaves your device. **[Open the app →](https://mryozai.github.io/esp-web-flasher/)**
