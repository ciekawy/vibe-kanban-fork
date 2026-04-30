# Shell czatu dla agent CLI

## Podsumowanie wykonawcze

Najkrótszy wniosek jest taki: nie ma dziś jednego projektu open source, który jednocześnie byłby **świetnym gotowym shellem dla wielu agent CLI**, miał **bogate in‑chat widgety i artefakty**, był **lekki/modularny**, miał **dobrą obsługę mobile**, i jeszcze był na **wyraźnie permissive licencji**. Jeśli chcesz **gotową bazę do komercyjnego forka pod agent CLI**, najlepszym punktem startowym jest **AionUi**: ma już wieloagentową agregację wielu CLI, WebUI na telefon, podgląd plików/Markdown/HTML/PDF/Office i licencję Apache-2.0. Jeśli chcesz **budować własny shell od zera**, najlepszą osią architektoniczną jest **CopilotKit + AG-UI**, a jeśli backend i tak ma być w stylu LangGraph/LangChain, najbardziej wartościowym referencyjnym UI jest **LangChain Agent Chat UI**. **CloudCLI** jest bardzo mocny jako zdalny/mobile shell z terminalem, ale **AGPL** czyni go dużo mniej wygodnym do zamkniętego komercyjnego produktu. citeturn11view0turn11view1turn11view3turn24view1turn12view0turn12view2turn12view3turn12view4turn8view3turn8view2turn22view0turn5view5

Od strony backendów sytuacja jest już znacznie lepsza: **Codex** potrafi emitować bogaty JSONL z eventami, reasoningiem, komendami, zmianami plików i planami; **Claude Code** ma `--output-format stream-json`; **Gemini CLI** ma strumień JSONL z eventami `message`, `tool_use`, `tool_result`, `result`; **OpenCode** wystawia headless serwer HTTP z **OpenAPI 3.1** i endpointem `/tui`. To oznacza, że sensowny shell nie powinien parsować “tekstowego transcriptu”, tylko normalizować **eventy** do wspólnego modelu sesji/turnów/narzędzi/reasoningu/artefaktów. Właśnie dlatego najlepszy praktyczny kierunek to: **własna warstwa adapterów + AG-UI‑podobny model zdarzeń + UI w stylu CopilotKit/LangChain**, a projekty produktowe typu AionUi, CloudCLI, LibreChat i NextChat traktować jako **dawców wzorców UX**, nie jako kompletne źródło architektury. citeturn28view0turn28view1turn28view2turn28view3turn28view4turn8view2

Dla CLI od entity["company","Anthropic","ai company"], entity["company","OpenAI","ai company"] i entity["company","Google","technology company"] rekomenduję więc dwutorowo: **produktowo** — AionUi jako najlepszą permissive bazę do forka; **architektonicznie** — CopilotKit + AG-UI jako najzdrowszy fundament dla własnego komercyjnego shella. Jeśli licencja copyleft nie przeszkadza, **CloudCLI** jest najmocniejszym istniejącym przykładem “remote/mobile IDE-like shell for agent CLIs”; jeśli najważniejsze są bogate artefakty, wyszukiwalność rozmów i produktowa kompletność, **LibreChat** jest najlepszym repozytorium do podbierania wzorców UX. citeturn11view0turn11view1turn11view3turn12view0turn12view2turn17view0turn17view1turn16search5turn8view2turn8view3

## Kryterium wiarygodności i metodologia

Ta analiza jest wiarygodna wtedy, gdy: po pierwsze, cechy każdego projektu są oparte przede wszystkim na **oficjalnych repozytoriach i dokumentacji**; po drugie, brakujące szczegóły są oznaczane jako **„nieokreślone”**, zamiast zgadywania; po trzecie, punkty 0–5 nie opisują “sympatii”, lecz **stopień udokumentowania i dojrzałości funkcji**; po czwarte, końcowa rekomendacja rozróżnia **surową sumę funkcji** od **dopasowania do Twojego use-case’u**. Samą strukturę oceny uporządkowałem zgodnie z dostarczonym przez Ciebie podejściem **evidence-first / source-to-evidence**, czyli “repo i docs jako źródło, nie marketingowy opis jako prawda”. fileciteturn0file0

Skala jest następująca: **5** = funkcja pierwszoklasowa i jasno udokumentowana; **4** = mocna, ale częściowa albo zależna od konkretnego stacku; **3** = dostępna pośrednio lub jako wzorzec/integracja; **2** = możliwa, ale wymaga zauważalnego własnego glue code; **1** = słaby sygnał albo wąska/uboczna implementacja; **0** = brak albo **nieokreślone** w źródłach oficjalnych. Surowa suma punktów nie jest jeszcze rekomendacją biznesową, bo dla Twojego scenariusza większą wagę mają: **licencja, natywność adapterów CLI, mobile, terminal, widgety i modularność**.  

## Ranking i wnioski porównawcze

Surowa, nieważona suma funkcji premiuje projekty najbardziej ogólne i najbogatsze produktowo. Dlatego w samym rankingu ogólnym wygrywają **CopilotKit/AG‑UI stack**, **LibreChat**, **LangChain Agent Chat UI** i **AG‑UI protocol**. To jest poprawne jako ocena “jak dużo z pudełka da się z tego uzyskać”, ale nie oddaje w pełni Twojego celu, bo tylko część kandydatów naprawdę rozumie agent CLI jako źródło zdarzeń. Z perspektywy **chat UI shell dla Claude Code/Codex/Gemini/OpenCode** praktyczny shortlist wygląda inaczej: **AionUi**, **CopilotKit + AG-UI**, **LangChain Agent Chat UI**, a przy akceptacji copyleft także **CloudCLI**; **LibreChat** jest świetnym dawcą gotowych wzorców UX, ale nie jest natywnie “CLI-shell first”. citeturn11view1turn11view3turn12view2turn8view3turn22view0turn5view5turn17view1

| Projekt | Suma 0–110 | Średnia | Werdykt praktyczny |
|---|---:|---:|---|
| CopilotKit / AG-UI stack | 84 | 3.82 | najlepszy stack do budowy własnego shella |
| LibreChat | 82 | 3.73 | najbogatszy gotowy produkt‑UI i najlepszy dawca funkcji |
| LangChain Agent Chat UI | 80 | 3.64 | najlepszy referencyjny UI, jeśli idziesz w LangGraph |
| AG-UI protocol | 79 | 3.59 | najlepszy substrat protokołu i modelu eventów |
| AionUi | 73 | 3.32 | najlepszy gotowy shell CLI na permissive licencji |
| AnythingLLM | 58 | 2.64 | bardzo mocny embed/RAG, słabszy fit do shella CLI |
| CloudCLI | 57 | 2.59 | bardzo mocny mobile+terminal, ale licencja AGPL obniża użyteczność biznesową |
| NextChat | 52 | 2.36 | najlepsza lekka inspiracja UX/PWA, nie runtime agentowy |
| mallahyari/agentic-chat-ui | 33 | 1.50 | dobry minimalny spike referencyjny, nie fundament produkcyjny |

Poniższy wykres pokazuje **surową czołówkę z macierzy**; pamiętaj jednak, że dla Twojego use-case’u **AionUi** awansuje wyżej dzięki realnej gotowości do pracy z agent CLI i permissive licencji.  

```mermaid
xychart-beta
    title "Top 4 według surowej macierzy funkcji"
    x-axis ["CopilotKit","LibreChat","LangChain UI","AG-UI"]
    y-axis "Punkty" 0 --> 90
    bar [84,82,80,79]
```

## Znormalizowana macierz funkcji

W tabelach niżej **0 = brak albo nieokreślone w oficjalnych źródłach**. Skróty: **Str** streaming, **MDM** Markdown+Mermaid, **Wid** widgety A2UI/MCP Apps, **Art** artefakty React/HTML, **Tool** karty narzędzi, **JSON** adaptery JSON/JSONL, **CLI** gotowość do Codex/Claude/Gemini/OpenCode, **Zał** załączniki, **Podg** podgląd załączników, **CoT** reasoning/CoT stream + collapse, **Tryb** tryby thinking; **Hist** historia/turns, **Fork** branching/forking, **M‑A** multi-agent, **Emb** embeddability, **Mod** modularność, **KomU** łatwość forka/użycia komercyjnego, **Społ** społeczność/aktywność.

| Projekt | Str | MDM | Wid | Art | Tool | JSON | CLI | Zał | Podg | CoT | Tryb |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| LibreChat | 5 | 5 | 3 | 5 | 4 | 3 | 1 | 5 | 4 | 5 | 2 |
| AionUi | 4 | 2 | 1 | 3 | 2 | 3 | 5 | 4 | 5 | 1 | 4 |
| CloudCLI | 4 | 1 | 2 | 2 | 1 | 3 | 5 | 2 | 4 | 0 | 0 |
| NextChat | 4 | 5 | 2 | 4 | 1 | 1 | 0 | 2 | 2 | 0 | 0 |
| AG-UI | 5 | 0 | 5 | 4 | 4 | 4 | 2 | 5 | 4 | 3 | 1 |
| LangChain Agent Chat UI | 5 | 4 | 4 | 4 | 5 | 3 | 1 | 2 | 2 | 5 | 3 |
| CopilotKit / AG-UI stack | 5 | 3 | 5 | 5 | 5 | 4 | 2 | 4 | 3 | 4 | 3 |
| AnythingLLM | 4 | 3 | 1 | 1 | 2 | 1 | 0 | 5 | 4 | 2 | 1 |
| mallahyari/agentic-chat-ui | 5 | 1 | 0 | 0 | 0 | 2 | 0 | 0 | 0 | 3 | 0 |

| Projekt | Hist | Fork | M-A | HITL | Emb | Mob | Mod | Lic | KomU | Term | Społ | Σ |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| LibreChat | 5 | 5 | 4 | 3 | 1 | 3 | 3 | 5 | 5 | 1 | 5 | 82 |
| AionUi | 4 | 1 | 5 | 4 | 1 | 5 | 2 | 5 | 5 | 2 | 5 | 73 |
| CloudCLI | 5 | 2 | 2 | 3 | 1 | 5 | 4 | 1 | 1 | 5 | 4 | 57 |
| NextChat | 4 | 1 | 1 | 0 | 1 | 5 | 4 | 5 | 5 | 0 | 5 | 52 |
| AG-UI | 3 | 2 | 3 | 4 | 5 | 4 | 5 | 5 | 5 | 1 | 5 | 79 |
| LangChain Agent Chat UI | 5 | 5 | 4 | 5 | 2 | 3 | 4 | 5 | 5 | 0 | 4 | 80 |
| CopilotKit / AG-UI stack | 4 | 2 | 3 | 5 | 4 | 3 | 5 | 5 | 5 | 0 | 5 | 84 |
| AnythingLLM | 4 | 0 | 2 | 1 | 5 | 3 | 4 | 5 | 5 | 0 | 5 | 58 |
| mallahyari/agentic-chat-ui | 1 | 0 | 0 | 0 | 2 | 4 | 4 | 5 | 5 | 0 | 1 | 33 |

Najważniejsza interpretacja macierzy jest taka, że projekty dzielą się na trzy klasy. **Produkty gotowe**: LibreChat, AionUi, CloudCLI, AnythingLLM, NextChat. **Staki i protokoły do budowy**: CopilotKit, AG‑UI, LangChain Agent Chat UI. **Lekki referencyjny spike**: `mallahyari/agentic-chat-ui`. W praktyce shell dla agent CLI zwykle potrzebuje **dwóch warstw naraz**: gotowego UX‑inspiratora plus własnego protokołu/adapterów.  

## Krótkie recenzje projektów

**LibreChat** to dziś najbogatszy open-source chat product w tym zbiorze: ma agentów, MCP, wyszukiwanie wiadomości/plików/snippetów, “chat with files”, gałęziowanie i fork rozmów, dynamiczny reasoning UI, resumable streams oraz artefakty React/HTML/Mermaid. Jego słabością jest brak natywnego nastawienia na agent CLI i brak lekkiej, wyodrębnionej warstwy embed/widget; jako baza do własnego shella traktowałbym go bardziej jako **kopalnię wzorców UX** niż jako gotowy adapter-host dla Claude/Codex/Gemini/OpenCode. citeturn17view1turn16search0turn16search1turn16search2turn16search5turn17view4

**AionUi** jest najsilniejszym kandydatem, jeśli Twoim celem jest **realny, wieloagentowy shell dla CLI** i jednocześnie chcesz permissive licensing. Repo deklaruje wsparcie dla wielu agentów CLI, auto-detekcję, równoległe sesje, team mode, centralne zarządzanie MCP, WebUI dostępne z przeglądarki/telefonu i bardzo dobry podgląd wyników — PDF, Word, Excel, PPT, kod, Markdown, HTML, Diff — a wszystko pod Apache-2.0. Słabszą stroną jest brak równie jasno opisanych standardów widgetów in-chat, kart narzędzi i jawnej UI semantyki CoT; to znakomita baza **produktowa**, ale mniej elegancki “frontend framework” niż CopilotKit czy LangChain UI. citeturn11view0turn11view1turn11view2turn11view3turn24view1turn30view1turn30view4

**CloudCLI** jest bardzo przekonującym przykładem “remote/mobile shella” dla agentów CLI: ma desktop/mobile UI, zintegrowany shell terminal, file explorer, Git explorer, plugin tabs, REST API i obsługę Codex/Claude/Gemini/Cursor, także w trybie sandboxów Docker/microVM. Główny problem jest licencyjny: projekt sam explicite tłumaczy, że przy AGPL uruchomienie zmodyfikowanej wersji jako usługi sieciowej wymaga udostępnienia źródeł tej zmodyfikowanej wersji użytkownikom usługi, co dla zamkniętego komercyjnego produktu jest realnym ograniczeniem. Innymi słowy: świetny wzorzec funkcjonalny, ale licencyjnie trudniejszy do “wyjęcia kawałka i zamknięcia”. citeturn12view0turn12view1turn12view2turn12view3turn12view4turn34view0

**NextChat** jest najlepszym kandydatem, jeśli potrzebujesz **lekkości, PWA, cross‑platform, szybkiego first paint i bardzo dobrego bazowego UX czatu**. Oficjalny README deklaruje Markdown, Mermaid, streaming response, PWA, artefakty, pluginy, nawet wsparcie MCP i realtime chat. Problem polega na tym, że nie jest to dojrzały “agent shell runtime”; rzeczy takie jak natywne adaptery CLI, karty narzędzi, HITL, reasoning/collapse czy wieloagentowość są albo poza zakresem, albo w źródłach pozostają nieokreślone. citeturn15view0

**AG‑UI** nie jest produktem końcowym, tylko najlepszym z badanych **substratem protokołu**. Jego wartość polega na tym, że jest lekki, event‑based, wspiera streaming, typed attachments, frontend tool calls i “thinking steps”, a do tego został zaprojektowany jako warstwa pośrednia między frontendem a agent backendem, niezależnie od transportu. Słabość jest oczywista: sam protokół nie da Ci gotowego UI, terminala, mobile polish ani natywnych adapterów do konkretnych CLI; trzeba to dobudować. Ale jeśli budujesz “na poważnie”, właśnie AG‑UI jest najlepszą osią wspólnego modelu zdarzeń. citeturn8view2turn18view0turn18view1turn18view2

**LangChain Agent Chat UI** to bardzo mocna referencja, jeśli planujesz backend w stylu LangGraph albo chcesz emulować jego semantykę. Oficjalne docs i repo jasno pokazują: real-time chat, tool visualization, interrupted threads, state forking/time-travel, branch switching, reasoning tokens w zwijanych blokach, approval workflows HITL i side-panel artifacts. Główna wada z Twojej perspektywy jest taka, że to UI dla świata LangGraph, nie dla natywnych agent CLI; potrzebujesz więc dodatkowej warstwy bridge, która przełoży eventy Claude/Codex/Gemini/OpenCode na semantykę `useStream`. citeturn5view5turn22view0turn8view4turn8view5turn8view6turn33view1turn33view2

**CopilotKit / AG‑UI stack** jest najlepszym kandydatem, jeśli chcesz budować **nowy, nowoczesny shell** z bogatymi widgetami i artefaktami. Repo i docs deklarują chat streaming, tool calls, backend tool rendering, generative UI, shared state, human-in-the-loop, `useAgent` headless layer, A2UI, MCP Apps/Open JSON, a także multimodal attachments — wszystko na MIT i w modularnym monorepo z pakietami. Słabość jest inna niż w produktach: to nie jest “gotowy multi‑CLI shell”, tylko **najlepsza skrzynka narzędziowa**, do której musisz sam dopisać bridge do CLI i politykę sesji/terminala/cache. citeturn8view3turn23view0turn23view1turn23view2turn7search0turn9search0turn9search1turn8view0turn8view1

**AnythingLLM** jest bardzo silny tam, gdzie shell ma być bardziej “assistant + docs + embed”, a mniej “coding agent shell”. Ma MIT, multi-user, agentów, MCP, attach vs RAG, clipboard paste dla tekstu/obrazów/plików, a nawet osobny publicznie osadzalny widget `<script>/<iframe>` z opcją pokazywania thoughtów. Ale jako baza pod shell dla Claude Code/Codex/Gemini/OpenCode wypada słabiej: nie ma mocnego modelu widgetów agentowych, branching/forking, terminala ani wyraźnie opisanego bridge do CLI JSONL/OpenAPI. citeturn19view0turn19view1turn21search0turn21search6turn21search7turn20view0turn29search8

**`mallahyari/agentic-chat-ui`** to dobry wybór jako **lekki referencyjny spike**. Repo jest bardzo małe, proste, na MIT, ma AG‑UI, streaming, responsywność i step visualization “thinking process in real time”. To jednak nie jest fundament produkcyjny: społeczność jest malutka, commitów jest mało, a załączniki, widgety, karty narzędzi, branching czy embeddability są w oficjalnych materiałach w dużej mierze nieokreślone. citeturn5view8turn32view0turn32view1turn32view2turn32view4turn32view5

## Rekomendowany blueprint i roadmap

Minimalny, ale zdrowy architektonicznie blueprint powinien wyglądać tak. **Warstwa rdzenia**: własny **canonical event bus** inspirowany AG‑UI, ale rozszerzony o semantykę CLI. Zamiast `message += text`, trzymaj zdarzenia typu: `session.started`, `turn.started`, `message.delta`, `reasoning.delta`, `tool.call.started`, `tool.call.completed`, `approval.requested`, `artifact.opened`, `attachment.added`, `terminal.chunk`, `usage.updated`, `turn.completed`, `turn.failed`. Taki model mapuje się dobrze na **Codex JSONL**, **Claude `stream-json`**, **Gemini streaming JSONL** i **OpenCode OpenAPI server**; dodatkowo nie przywiązuje UI do jednego dostawcy. citeturn28view0turn28view1turn28view2turn28view3turn28view4turn8view2

**Warstwa adapterów** powinna być całkowicie osobna od UI. Każdy adapter powinien implementować ten sam kontrakt: `startSession()`, `listSessions()`, `sendTurn()`, `resumeTurn()`, `cancelTurn()`, `attach()`, `streamEvents()`, `getCapabilities()`. W praktyce: dla **Codex** najpierw obsługuj `codex exec --json`, a dopiero później dodaj pełny `app-server` dla approvals, historii i bogatszego RPC; dla **Claude Code** wykorzystuj `stream-json` z partial messages i osobno obsługuj event retry; dla **Gemini CLI** traktuj `tool_use`/`tool_result` jako natywne zdarzenia kart narzędzi; dla **OpenCode** preferuj headless server i spec OpenAPI, a endpoint `/tui` zostaw jako fallback do zdalnego sterowania istniejącą sesją. citeturn28view0turn28view1turn28view2turn28view3turn28view4

**Strategia widgetów** powinna być dwupoziomowa. Poziom pierwszy: **bezpieczne, deklaratywne widgety** przez **A2UI** albo host‑controlled typed components; to jest idealne dla checklist, tabel, kart statusu, formularzy, mini‑chartów i interaktywnych approval cards. Poziom drugi: **sandboxowane open-ended applets** przez **MCP Apps** w iframe/postMessage, z bardzo wyraźnie oddzieloną polityką bezpieczeństwa. Taki podział jest ważny, bo A2UI daje przewidywalność i łatwość osadzenia w produkcie, a MCP Apps pozwala dopiero tam, gdzie potrzebujesz bardziej “aplikacyjnego” UX. citeturn8view0turn8view1turn8view2turn8view3

**Reasoning i tryby thinking** powinny być ujawniane świadomie, nie przez przypadek. Najbezpieczniejszy model UI to cztery poziomy: `off`, `summary`, `steps`, `native`. `summary` pokazuje zwięzły opis postępu; `steps` pokazuje uporządkowane kroki, karty narzędzi i decyzje bez surowego CoT; `native` pokazuje tylko to, co backend jawnie emituje i co polityka produktu dopuszcza. To jest spójne z tym, że AG‑UI modeluje raczej **thinking steps** niż surowy CoT, a LangChain/CopilotKit mają gotowe wzorce dla reasoning tokens i collapsible reasoning blocks. citeturn8view2turn8view6turn33view2turn9search0turn9search2

**Terminal** powinien być komponentem opcjonalnym, ale pierwszoklasowym. Nie wkładałbym pełnego terminala do głównego transcriptu; lepiej dać **sidecar terminal panel** albo osobną zakładkę: transcript pokazuje ustrukturyzowane karty poleceń i wyników, a przycisk “otwórz w terminalu” rozwija pełny strumień PTY. Wzorzec CloudCLI pokazuje, że zintegrowany terminal i plugin tabs są bardzo użyteczne, ale w produkcie mobilnym trzeba dać osobny tryb “line editor” z dobrym copy/paste i prostą edycją pojedynczej linii zamiast udawania pełnego desktopowego terminala na małym ekranie. citeturn12view1turn12view2turn31view4

**Mobile UX** powinien być projektowany od początku, nie “po desktopie”. Najlepsze wzorce z tej listy są jasne: WebUI dostępne z telefonu w AionUi, responsive mobile shell w CloudCLI i lekki PWA-first model w NextChat. Praktycznie oznacza to: jednokolumnowy transcript, dolny composer, zwijane bloki reasoning/tools, artefakty i podglądy jako full-screen sheets, osobny ekran załączników i sesji, a na małym ekranie ukryty terminal otwierany tylko na żądanie. citeturn11view1turn12view0turn15view0

Roadmapę wdrożeniową ustawiłbym tak. **MVP:** canonical event bus, adaptery dla Codex/Claude/Gemini/OpenCode, streaming Markdown, collapsible reasoning, karty narzędzi, lista sesji/turnów, załączniki plikowe + tekstowe, podgląd Markdown/HTML, usage bar z `input/cached_input/output tokens` i wskaźnikiem presji kontekstu. To ostatnie jest ważne, bo **Codex** raportuje `cached_input_tokens`, a **OpenCode** odsłania konfigurację `setCacheKey`, permissions i compaction (`auto`, `prune`, `reserved`) — warto to wystawić użytkownikowi zamiast chować. citeturn28view0turn26view1turn26view2turn26view4

**Faza następna:** A2UI dla standardowych widgetów, sandboxowane MCP Apps, wyszukiwanie plików/snippetów, approval/HITL, sidecar terminal, branch/fork rozmów. **Faza późniejsza:** multi-agent orchestration, embeddable widget SDK, multi-device resume/sync, polityki uprawnień per adapter i eksport sesji do wspólnego formatu audytowego. Jeśli miałbym wskazać jedną rekomendację końcową: **forkuj AionUi, jeśli chcesz szybciej mieć działający produkt permissive; buduj na CopilotKit + AG‑UI, jeśli chcesz najlepszą architekturę długoterminową; wyciągaj wzorce z LibreChat i LangChain UI; unikaj uzależnienia własnego core od AGPL CloudCLI, chyba że akceptujesz copyleft.** citeturn11view0turn11view1turn8view3turn8view2turn17view1turn5view5turn33view1turn33view2turn12view4

W kilku miejscach pozostają luki. W oficjalnych źródłach części projektów — szczególnie **AionUi**, **CloudCLI**, **AnythingLLM** i lekki reference repo — nie zawsze da się jednoznacznie potwierdzić: Mermaid render w transcriptcie, ścisłe in-chat widgety A2UI/MCP Apps, pełne karty narzędzi, albo dojrzałe UI reasoning/collapse. Te pola potraktowałem jako **nieokreślone** i celowo nie dopowiadałem ponad dokumentację. Dlatego tę analizę warto czytać tak: **najpierw architektura i licencja, potem UX szczegóły**.