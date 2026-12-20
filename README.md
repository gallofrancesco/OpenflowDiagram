# OpenflowDiagram

Ambiente di programmazione con diagrammi di flusso, con esecuzione
passo passo e traduzione del diagramma in **C, C++, Java, Python e pseudocodice Cambridge**.
Include inoltre due strumenti per lo studio dell'informatica: un laboratorio di **circuiti logici** e un
**visualizzatore SQL**.

## Schermate

![La finestra principale: diagramma, console e variabili](src/docs/img/overview.png)

*La finestra principale: diagramma, console e variabili.*

![Scheda Pseudocodice con anteprima del diagramma](src/docs/img/pseudo-editor.png)

*Pseudocodice: si scrive il testo e il diagramma compare a fianco.*

![Simulatore di circuiti logici](src/docs/img/logic-circuit.png)

*Circuiti logici: porte, fili e valori in tempo reale.*

![Semplificatore di espressioni e tabella di verità](src/docs/img/logic-simplify.png)

*Tabelle di verità e semplificazione di espressioni.*

![Visualizzatore SQL, clausola per clausola](src/docs/img/sql-steps.png)

*SQL: come la query viene eseguita, passo per passo.*

## Uso

- Installer: `dist\OpenflowDiagram Setup 1.0.0.exe` (installazione per utente, collegamenti su desktop e menu Start).
- File: formato `.fprg` (XML), compatibile con i file di Flowgorithm per i blocchi standard.
- Esempi: menu **File › Esempi**.
- Esecuzione: **Esegui** (F5), **Passo** (F10, un blocco alla volta), **Pausa** (F6), **Ferma** (Maiusc+F5).
- Codice sorgente: finestra mobile che si apre col pulsante **Codice** (F4). Il linguaggio *Pseudocode (Cambridge)*
  segue la guida ufficiale IGCSE/A Level; si può salvare come file di testo.
- Pseudocodice come punto di partenza (la prima scheda, **Pseudocodice**, è quella iniziale di un programma vuoto; **Applica al diagramma** crea i blocchi, **Ricarica dal diagramma** riscrive il testo): **File › Nuovo da pseudocodice…** e **Importa pseudocodice…** aprono un editor con anteprima
  del diagramma in tempo reale; **Programma › Modifica come pseudocodice…** apre la scheda con il programma corrente. La sintassi
  è quella Cambridge (`DECLARE`, `IF`/`WHILE`/`REPEAT`/`FOR`/`CASE`, `PROCEDURE`/`FUNCTION`, `TYPE`, file…); non sono supportati
  OOP, `DATE`, insiemi e puntatori, e `RETURN` può stare ovunque (anche dentro `IF` e cicli), perché esiste un blocco **Ritorna**.
- Tabella di traccia: scheda **Tabella di traccia** (pulsante **Traccia**, F7). Si scelgono variabili ed
  espressioni/condizioni da seguire; la tabella si riempie durante l'esecuzione (anche passo passo)
  e si esporta in PNG.

## Il linguaggio

Oltre ai blocchi classici (Dichiara, Assegna, Input, Output, Se, Mentre, Per, Ripeti, Chiama, file) ci sono:

- **Caso** (scelta multipla con valori, intervalli `1 to 5` e ramo Altrimenti) e **Costante**.
- Tipi `Integer`, `Real`, `String`, `Char` (`'A'`) e `Boolean`; operatori `div` e `mod`; funzioni su stringhe
  (`LCase`, `UCase`, `Left`, `Right`, `Mid`) e `Rand`.
- Array con limite inferiore a scelta, a una o due dimensioni (`m[r, c]`), con copia dell'intero array.
- Parametri **ByVal/ByRef** (in C e C++ il codice generato usa puntatori e riferimenti; in Java e Python passa per valore).
- **Tipi definiti dall'utente** (enumerati e record) da **Programma › Tipi di dato…**.
- File di testo in lettura, scrittura e aggiunta, e file **ad accesso casuale** (Posiziona nel file, Leggi record,
  Scrivi record; nel codice C, C++, Java e Python questi blocchi non sono tradotti, lo pseudocodice sì).

Non sono supportati: programmazione a oggetti, tipi `DATE`, insiemi e puntatori.

## Strumenti

Dal menu **Strumenti**:

- **Circuiti logici…** — scheda *Espressione* (tabella di verità, semplificazione in somma di prodotti e prodotto di
  somme con implicanti primi, mappa di Karnaugh), scheda *Circuito* (editor di porte AND, OR, NOT, NAND, NOR, XOR, XNOR
  con simulazione; un clic su una riga della tabella applica gli ingressi) e scheda *Porte* (riferimento delle porte).
  Solo circuiti combinatori.
- **Visualizzatore SQL…** — `SELECT` con `JOIN`, `WHERE`, `GROUP BY`, `HAVING`, `ORDER BY`, `LIMIT`, `DISTINCT` e funzioni
  di aggregazione, più `CREATE TABLE`, `INSERT` e importazione da CSV. Database di esempio: Hospital, School, Shop. La scheda
  *Passaggi* mostra la tabella prodotta da ogni clausola. I database restano in memoria. Non ci sono `UPDATE`, `DELETE`,
  `RIGHT JOIN` e sottoquery.

## Sviluppo

```
npm install                 # poi, se npm blocca gli script: node node_modules/electron/install.js
npm start                   # avvia l'app
npm test                    # test del nucleo (interprete, formato file, logica, SQL); il codice generato viene eseguito con python e java
npm run dist:win            # installer Windows (dist/OpenflowDiagram Setup x.y.z.exe)
npm run dist:linux          # AppImage, .deb e .tar.gz (da Windows riesce solo il .tar.gz)
npm run dist:mac            # .dmg e .zip universali (solo su un Mac)
```

## Build per Windows, macOS e Linux

La pipeline [`.github/workflows/build.yml`](.github/workflows/build.yml) costruisce i pacchetti dei tre sistemi su
macchine GitHub vere a ogni push su `main`: si scaricano dalla pagina *Actions* del repository. Creando un tag
`vX.Y.Z` (`git tag v1.0.1 && git push --tags`) i pacchetti vengono pubblicati anche in una *Release*.

I pacchetti non sono firmati: Windows SmartScreen e macOS Gatekeeper mostrano un avviso al primo avvio
(su Mac: clic destro sull'app › Apri). Per eliminarlo servono un certificato di firma Windows e un account
Apple Developer, da configurare come segreti della pipeline.

Per eseguire nei test anche il C e il C++ generati, imposta `OPENFLOWDIAGRAM_CC` e `OPENFLOWDIAGRAM_CXX`
(ad es. `python -m ziglang cc` / `python -m ziglang c++`).

Test dell'interfaccia: `electron tests/ui-smoke.cjs <screenshot.png> [programma.fprg] [script.js]`
(da un terminale senza `ELECTRON_RUN_AS_NODE`). Con `--commands=logicTool` (o `sqlTool`) apre uno strumento; con `--late` lo
script gira dopo i comandi.

Gli esempi in `examples/` si rigenerano dai programmi di prova con `node tests/make-examples.mjs`.

## Guida introduttiva

La guida illustrata è `src/docs/guida.html` (nell'app: **Aiuto › Guida introduttiva**, F1); la versione PDF è
`docs/OpenflowDiagram - Guida introduttiva.pdf`. Esiste anche la sorgente LaTeX
`docs/OpenflowDiagram - Guida introduttiva.tex` (`xelatex` dalla cartella `docs/`, scrive lo stesso PDF).
Per rigenerare la versione HTML/PDF dopo modifiche all'interfaccia:

```
node tools/screenshots.mjs          # screenshot dall'interfaccia vera → src/docs/img/
node tools/make-guide.mjs           # src/docs/guida.html
electron tools/guide-pdf.cjs        # PDF
```

## Struttura

- `src/core/` — modello e formato file, linguaggio delle espressioni, interprete, generatori di codice (`codegen/`),
  motore di logica booleana (`logic.js`), motore SQL (`sql.js`), parser dello pseudocodice (`pseudoparse.js`), testi IT/EN
- `src/ui/` — diagramma (layout e SVG), finestre di dialogo, pannelli, controller, strumenti di logica e SQL
- `main.cjs`, `preload.cjs` — processo principale di Electron e ponte verso il file system
