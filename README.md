# GNS3 Console Upload

Statische HTTPS-uploader voor de menuactie **Upload config** bij Cisco- en Palo Alto-toestellen in GNS3. Open de pagina vanuit GNS3 om de bronconfig te ontvangen.

## Wisselen vanuit het 24Fa-rack

Open **Upload config** vanuit Project 2026 - 24Fa. Klik links in het rack op de volgende router, switch of firewall. De uploader haalt de bijbehorende opgeslagen kopie op uit Configcache. Laat het GNS3-tabblad daarvoor open.

De brongegevens tonen de datum van de Configcache-kopie en of de laatste opslag is bevestigd. De uploader markeert ook onbevestigde kopieën en vorige kopieën waarvoor een nieuwere opslagversie is gemeld.

Een open COM-verbinding blijft beschikbaar terwijl je in het rack wisselt. Sluit de consolekabel aan op het gekozen toestel en druk op **Enter** voor een verse prompt. Een fabrieksnaam zoals `Switch#` werkt direct. Een herkenbare naam van een ander racktoestel blokkeert de upload. Je start elke upload zelf. Tijdens een overdracht wacht de toestelkeuze tot de consolebewerking klaar is.

Bij een volledig bevestigde overdracht verschijnt kort confetti. Een beoordeeld PAN-OS 10.1- of 10.2-profiel rondt de overdracht af met validatie op de firewall. De animatie volgt je instelling voor minder beweging.

## Fysieke console en upload

Gebruik Chrome of Edge op de laptop met de USB-consolekabel. Sluit PuTTY en kies bij **Fysieke console** de juiste snelheid (standaard 9600 baud). Klik op **Verbinden** en selecteer de COM-poort. De verbinding opent zonder bytes te versturen. Druk zelf op **Enter** om de prompt op te vragen. Gebruik `show version` om het toestel te controleren, `enable` om van `>` naar `#` te gaan en `end` om configuratiemodus te verlaten. De terminal biedt ook spatie bij `--More--` en Ctrl+C.

Klik in het donkere consolevlak en typ op de regel achter de IOS-prompt. De invoer scrolt mee met de uitvoer. Druk op **Tab** om een unieke afkorting door IOS te laten aanvullen. Gebruik **Enter** om het commando uit te voeren.

Blader met **↑** en **↓** door de commando’s die je tijdens deze verbinding hebt verstuurd. Met **↓** voorbij het nieuwste commando keer je terug naar je concept. Druk op **?** om direct de opties van IOS te zien. Typ bijvoorbeeld `show ` gevolgd door **?** voor de argumenten van `show` of typ `sh?` voor commando’s die met `sh` beginnen. Je invoer blijft staan, ook als de IOS-help meerdere pagina’s beslaat.

Met **write erase**, **delete flash:vlan.dat**, **reload** en je persoonlijke snelknop vul je de promptregel. Je kunt de tekst controleren of aanpassen en daarna met **Enter** versturen. Voer je tekst in via **Eigen sneltekst instellen**. De knop toont de bewaarde tekst ook in volgende uploadvensters in deze browser.

De Cisco-console toont de seriële uitvoer inclusief gevoelige regels en teruggestuurde commando’s. Wachtwoorden zijn zichtbaar in het invoerveld terwijl je typt. Na Enter toont het transcript wat IOS zelf terugstuurt.

Een geldige GNS3-bronconfig, de gewone IOS-`#`-prompt en een klik op **Upload naar router** of **Upload naar switch** starten de overdracht. De uploader controleert de prompt opnieuw op dezelfde COM-verbinding en vergrendelt de invoer zolang hij zelf schrijft.

Bij R-CHI1, R-NY en R-Provider staat het profiel **C8200L-1N-4T met IOS XE 17.12** standaard aan. Het vertaalt de Rack 4-poortnamen in interfaceblokken, subinterfaces, routes, OSPF-regels en interfacealiassen. Voor de overdracht controleert de pagina het model, de IOS XE-versie en de vier ingebouwde poorten.

Bij S-CHI, S-NY, SW-BRU-ACC1 en SW-BRU-ACC2 staat het profiel **Catalyst 2960** bij elke nieuwe uploadpagina standaard aan. De pagina controleert het fysieke model en de IOS-versie vóór de overdracht. Je kunt het profiel per sessie uitvinken.

Voor deze vier bronnen zet het profiel de ontbrekende definitie van een gebruikt lab-VLAN vóór de interfacecommando’s. Het neemt bestaande VLAN-definities over en vult ontbrekende gebruikte lab-VLAN’s aan met de voor 24Fa gecontroleerde namen (10 DATA, 20 Wireless, 100 MGMT, 200 SERVERS, 999 PARKING en 1000 NATIVE). IOS kan die VLAN’s bij toepassing direct in `vlan.dat` bewaren. [Cisco IOS 15.0(2)SE](https://www.cisco.com/c/en/us/td/docs/switches/lan/catalyst2960/software/release/15-0_2_se/configuration/guide/scg2960/swvlan.pdf)

Bij een volledige access-switchbron maakt de vertaler ook de administratieve stand van de aanwezige managementinterface Vlan100 expliciet. De uploader leest deze stand na de overdracht mee uit. Bij Cisco-bronnen met een nameserver maakt het fysieke profiel de ingeschakelde DNS-lookup expliciet als de bron deze standaardinstelling weglaat. Een aanwezige `no ip domain-lookup` blijft behouden. De DNS-broninterface wordt pas ingesteld nadat de bedoelde interface is geconfigureerd. Op de C8200L wordt ook de DNS-interfaceverwijzing naar het fysieke poortnummer vertaald.

Voor **SW-BRU-CORE1** en **SW-BRU-CORE2** vink je het **Rack 4**-profiel aan. Kies bij **Eerste poortcijfer** het cijfer van de fysieke switch. De standaardkeuze is 1. Bij keuze 3 wordt `GigabitEthernet0/0/17` bijvoorbeeld `GigabitEthernet3/0/17`. De bron moet de verwachte Port-channel1-trunk en LACP-leden op 47/48 bevatten. Poorten 25–46 moeten uitstaan in parkeer-VLAN 999. Klik bij de gewone IOS-`#`-prompt op **Upload naar switch**. Vóór `configure terminal` controleert de uploader de verse prompt, de 48 fysieke poortnamen en of IOS de OSPF-uitlezing aanvaardt. Tijdens die controle bladert de uploader vanzelf door uitvoer met `--More--`.

Staat de losse regel `ip cef` in de Rack 4-bron, dan vraagt de uploader met `show ip cef summary` de status op. Zodra IOS bevestigt dat IPv4 CEF al actief is, haalt de uploader die regel uit de verzendlijst. De uploadstatus vermeldt de overgeslagen opdracht.

Bij een via de console bevestigde WS-C3750X-48P zet de uploader `negotiation auto` op de fysieke koperpoorten om naar `speed auto` en `duplex auto`.

Bij SW-BRU-CORE2 laat het fysieke Rack 4-profiel `errdisable recovery cause pagp-flap` weg. Het bijbehorende interval van 60 seconden vervalt wanneer geen andere hersteloorzaak is ingeschakeld. De voorvertoning en verzendlijst volgen dit filter. Bij een eerder geconfigureerde fysieke switch kan de herstelinstelling nog aanwezig zijn.

Het Rack 4-profiel en het Catalyst 2960-profiel voor een volledige 24Fa-snapshot maken de administratieve stand van de opgenomen switchinterfaces expliciet. De uploader leest die stand op het fysieke toestel terug. Bij een afwijkende of ontbrekende poortstatus stopt hij vóór eventuele opslag. Na een gekozen opslagopdracht leest hij ook de opgeslagen poortstand terug.

Bij een geslaagde overdracht of een IOS-weigering blijft de verbinding open voor handmatige controle. Op de losse Cisco-pagina open je voor een nieuwe overdracht opnieuw **Upload config** vanuit GNS3. **Verbreken** sluit de verbinding. **Upload stoppen**, een I/O-time-out of verlies van de poort sluit de verbinding en bewaakt de vrijgave.

**Opslagopdrachten uit de config filteren** staat standaard aangevinkt. Uitvinken neemt `write memory` en `copy running-config startup-config` mee als deze in de opgehaalde bron staan. De uploader voert ze na `end` uit, zodat de fysieke switch de configuratie ook voor een herstart bewaart. Andere opslagvarianten blijven gefilterd.

Met het opslagfilter aan vervalt ook de zelfstandige globale regel `service compress-config` uit het voorbeeld en de overdracht. Met het opslagfilter uit verstuurt de uploader die regel op haar oorspronkelijke positie in de running-config.

**L2-switch: no ip routing weglaten** verschijnt als de bron die zelfstandige IOS-opdracht bevat. Bij de vier accessswitches hierboven staat het dan standaard aan. Het filter laat die opdracht weg uit het uploadvoorbeeld, de totaaltelling en de fysieke overdracht. Je kunt het vinkje per sessie aanpassen. Het opslagfilter werkt onafhankelijk.

De uploader laat de twee zelfstandige exportmarkeringen `boot-start-marker` en `boot-end-marker` weg. Het voorbeeld en de opdrachtentelling volgen de verzendlijst. Echte `boot`-opdrachten behouden hun plaats. Bij een time-out meldt de pagina welke genummerde opdracht niet is bevestigd. Alleen commandonamen uit de lijst met veilige labels worden getoond.

## SNMP-profiel voor Zabbix

Bij een Cisco-bron met de Zabbix-view, groep en beheer-ACL staat **SNMP profiel** standaard aan. Vanuit 24Fa stelt de uploader de twee sleutels klaar voor ingelogde gebruikers met toegang tot de gekozen toestelconsole. De sleutels zijn leesbaar in de invoervelden en onder **SNMP-regels bekijken**. Haal het vinkje weg als je zonder dit profiel wilt uploaden. Klik op **Upload naar router** of **Upload naar switch** om de overdracht te starten.

De uploader controleert eerst de SNMPv3-gebruiker op het fysieke toestel. Hij behoudt een passend account of maakt de ontbrekende gebruiker na de gewone configuratie aan. Het fysieke toestel behoudt zijn eigen Engine ID. De gebruiker wordt vóór eventuele opslag opnieuw via de console gecontroleerd. Controleer de werkelijke uitlezing daarna in Zabbix.

Bij een gewone upload met het **C8200L-profiel** en **SNMP profiel** aangevinkt, probeert de uploader een uitgeschakelde SNMP-agent automatisch af te handelen zodra de basisconfiguratie bevestigd is. Hij controleert de actieve view, groep en ACL en verifieert de gebruiker vóór een eventuele opslagopdracht.

Als het **C8200L-profiel** de basisconfiguratie heeft toegepast en de SNMP-controle daarna kan worden hervat, verandert de uploadknop in **SNMP opnieuw proberen**. Met de juiste IOS-prompt en ingevulde sleutels hervat deze actie alleen de SNMP-controle in de running-config.

De fysieke Cisco-console toont de volledige verstuurde opdrachten, ook wanneer IOS de echo afkort. Wachtwoorden die je als antwoord op een aanmeldprompt typt, blijven verborgen.

## Palo Alto via USB-console

Bij **FW-NY** en **FW-BRU** staan de Configcache-datum en het doelprofiel boven de uploadknop. Kies bij **PAN-OS-doelversie** de reeks van de aangesloten firewall en open **Configuratie bekijken** om de klaargezette `set`-opdrachten te zien.

Bij iedere fysieke USB-upload vraagt de rackuploader de gekozen Configcache-kopie opnieuw op. Een onbevestigde bron blokkeert de overdracht. Is de kopie of inhoud intussen gewijzigd, dan toont de pagina de vernieuwde regels ter beoordeling. Start de upload daarna opnieuw via dezelfde consoleverbinding.

**Toestel controleren** vermeldt de ZTP-stand wanneer PAN-OS die levert. Wanneer een PA-440 actief in ZTP staat, kan de uploadknop de overschakeling naar standaardmodus voorbereiden. Controleer het serienummer en bevestig dat de bestaande configuratie en logs mogen worden gewist. De uploader verstuurt `set system ztp disable` en beantwoordt de specifieke CLI-bevestiging met `y`. Wacht op de herstart, verbind de console zo nodig opnieuw, meld je aan en start de upload opnieuw. De uploader controleert het serienummer, model, versie en de stand `Disabled` voordat hij verdergaat. Een onbekende ZTP-stand of een ander model blijft geblokkeerd voor automatisch herstel. [Palo Alto-documentatie](https://docs.paloaltonetworks.com/ngfw/getting-started/initial-setup-configuration-ngfws)

Bij een herkend ZTP-templateconflict op een lokale PA-440 biedt de uploader tijdens een gewone profielupload of **Maak blanco XML** automatisch de herstelprocedure aan. De optie **ZTP-template vooraf herstellen (optioneel)** kan de procedure ook direct laten starten bij een eerder onderbroken kandidaat en wordt na een ZTP-herstart voorgeselecteerd. De uploader controleert eerst de ZTP-stand, Panorama-status en lokale Panorama-serverinstellingen. Bevestig het fysieke serienummer, dat de firewall uitsluitend lokaal wordt beheerd en dat een eventuele onvolledige kandidaat mag worden vervangen. De uploader laadt de actieve configuratie in de kandidaat, schakelt de achtergebleven template en shared-policy volgens de herstelprocedure uit en bouwt het gekozen profiel of de blanco XML opnieuw op. Na geslaagde validatie kan één `commit force` volgen bij een vrijgegeven activering. Een open wachtwoordwijziging, centraal beheer, onbekende status of onverwachte CLI-reactie stopt het herstel. [Herstelprocedure van Palo Alto Networks](https://knowledgebase.paloaltonetworks.com/KCSArticleDetail?id=kA14u0000001UiOCAU)

Na een eerste aanmelding kan een gewijzigd admin-wachtwoord nog uitsluitend in de kandidaat staan. Als deze situatie wordt vastgesteld, geeft de uploader gerichte instructies om `show config diff` en `show config list changes` te controleren en de bedoelde accountwijziging afzonderlijk te valideren en committen, of bewust te verwerpen. Daarna kan de blanco-XML-builder of de profielupload opnieuw worden gestart.

Verbind de USB-console en klik in het donkere consolevlak. Typ de gebruikersnaam, het wachtwoord en commando's direct achter de actuele prompt en druk op Enter. Het aanmeldwachtwoord is leesbaar tijdens het typen. Na Enter wordt het invulveld gewist en de wachtwoordecho wordt afgeschermd. Een afgewezen aanmelding toont opnieuw de loginprompt. De invoer verdwijnt zolang de uploader de console bestuurt. De automatische upload schermt VPN- en SNMPv3-opdrachten met hun antwoorden af. Een handmatig opgevraagde vergelijking kan gevoelige gegevens bevatten. Bij toestelcontrole en upload schakelt de pagina de CLI-paginering uit en stelt ze de terminalhoogte en -breedte in op 500. De pagina controleert het fysieke toestel en de candidate voordat ze de configuratiecommando’s verstuurt.

De profielen **PAN-OS 10.1** en **PAN-OS 10.2** passen de vertaalregels toe op de gekozen PAN-OS 11.2-kopie uit Configcache van FW-BRU of FW-NY. Nieuwe adressen, policies en poortinstellingen gaan mee wanneer de bron voldoet aan de ondersteunde configuratiestructuur. **Bronversie** toont de oorspronkelijke USB-regels voor de PA-VM. Een upload controleert het model, de gekozen PAN-OS-reeks en de candidate. [Compatibele firmware per model](https://docs.paloaltonetworks.com/compatibility-matrix/reference/supported-os-releases-by-model/palo-alto-networks-next-gen-firewalls)

Het fysieke profiel zet de hostnaam één keer op de geselecteerde projectnaam, `FW-BRU` of `FW-NY`. De lokale aanmelding blijft behouden. Voor zowel PA-220 als PA-440 stelt USB het vaste MGT-adres van de vestiging in. FW-BRU krijgt `192.168.1.2/24` en FW-NY `192.168.1.1/24`. Een tegenstrijdige naam in de bron blokkeert de upload. Controleer vóór verzending de poorten, zones en regels. Als de actieve firewall security-, NAT- of PBF-regels heeft en de volledige bijbehorende groep ontbreekt in de verzendlijst, stopt de uploader vóór het vervangen van de kandidaat.

Zabbix meet de firewalls via hun loopback. FW-BRU gebruikt `10.4.6.66` en FW-NY `10.1.6.65`. De fysieke USB-upload controleert in de Configcache van FW-BRU de PBF-regel die SNMP-verzoeken van Zabbix naar de loopback van FW-NY over GRE stuurt. Een ontbrekende of afwijkende regel blokkeert de upload. Controleer na activatie van beide firewalls in Zabbix of de RX- en TX-metingen nieuwe tijdstempels krijgen.

Open **Upload config** vanuit het actuele 24Fa-rack. De uploader gebruikt voor beide modellen dezelfde SNMPv3-gebruikersnaam en de bijbehorende sleutels van de vestiging. De beveiligde gegevens komen bij verzending via het aangemelde GNS3-venster. Een onbevestigde bron, ontbrekend privéprofiel, afwijkende beheerinstelling of openstaande wijziging blokkeert de upload. Bij een overeenkomende bestaande gebruiker vraagt de uploader eerst toestemming om de sleutels opnieuw in te stellen.

Bewaar voor je begint een herstelkopie. **Uploaden en activeren** laadt de actieve configuratie als basis in een schone kandidaat en bouwt netwerk, beleid en projectobjecten opnieuw op. De teller bevat ook de VPN-opdracht, drie opdrachten voor MGT en vijf voor de SNMPv3-gebruiker. [PAN-OS-scriptingmodus](https://docs.paloaltonetworks.com/ngfw/pan-os-cli-quick-start/get-started-with-the-cli/customize-the-cli)

**Commit blokkeren** staat standaard uit. De fysieke upload bereikt 100% na validatie, een geslaagde commit of de bevestiging dat er geen wijzigingen zijn, en controle van de actieve hostnaam, het serienummer, het model, de softwareversie, het beheeradres en het SNMPv3-profiel. Controleer daarna HTTPS op de beheerpoort en kijk of Zabbix nieuwe meetwaarden ontvangt. Met het vinkje aan blijft de upload beperkt tot de kandidaat en zijn handmatige commits geblokkeerd. In dat geval bevestigt 100% alleen dat de kandidaat gevalideerd is of al overeenkomt met de actieve configuratie.

De overdracht stopt bij een fout en de status vermeldt de betrokken stap bij ontbrekende seriële uitvoer. Het XML-bestand van de virtuele firewall blijft beschikbaar via Configcache.

Met **Maak blanco XML** op de PA-440 (PAN-OS 10.1) bouw je de lokale herstelkopie `Clean-Install-Configuration.xml`. Vul het gewenste nieuwe admin-labwachtwoord tweemaal in. Beide wachtwoordvelden tonen de ingevoerde tekens en worden bij het sluiten van het dialoogvenster gewist. De uploader stelt dit wachtwoord in op het admin-account en maakt een meerregelige loginbanner met dezelfde aanmeldgegevens en de twee herstelcommando’s (`load config from Clean-Install-Configuration.xml` en `commit`). Hij controleert de volledige banner, de gewijzigde admin-wachtwoordhash en de overige accountinstellingen vóór validatie, het opslaan van de XML en de commit. Na de commit leest hij de actieve admin-configuratie opnieuw uit. De wachtwoordwijziging kan al vóór de commit actief zijn; controleer bij een onderbreking eerst het toestel. Bouw bestaande herstelkopieën opnieuw vanuit een ingelogde beheersessie wanneer de aanmeldgegevens en banner niet overeenkomen. Bij **Clear config** wordt de opgeslagen herstelkopie geladen en gecontroleerd. De normale PAN-OS-commit valideert en activeert die in één job. Als het toestel meldt dat er geen wijzigingen zijn, controleert de uploader de lege kandidaatdiff voordat de actie slaagt.

De builder herstelt na zijn commit eerst de terminalinstellingen met een ruimere wachttijd. Wanneer de commit geslaagd is maar het teruglezen wordt onderbroken, vermeldt de status afzonderlijk de geslaagde commit en de open nacontrole. Verbind de console zo nodig opnieuw en klik op **Controleer blanco XML**. Deze actie leest de opgeslagen XML en de actieve configuratie uit en vergelijkt de blanco instellingen, de loginbanner en het admin-account. Het is een uitlezing die het bestand en de kandidaat niet wijzigt en geen commit start.

### XML via MGT op de PA-440

1. Open **Upload config** vanuit GNS3 en kies **XML via MGT · PA-440**. **Download XML uit Configcache** bewaart de laatste beschikbare kopie op je computer. De status toont de opnamedatum, XML-versie en verificatie van de opslag.
2. Gebruik **MGT controleren via USB** om firmware, beheer-IP, HTTPS en Ethernet-link te vergelijken. **Standaard MGT klaarzetten** zet de ontbrekende instellingen in een schone candidate en laat PAN-OS die valideren. Het statische adres is `192.168.1.1/24` voor FW-NY en `192.168.1.2/24` voor FW-BRU. Activeer de gevalideerde instellingen met een handmatige commit.
3. Sluit een Ethernetkabel rechtstreeks aan op **MGT** en gebruik `192.168.1.10/24` op de bekabelde adapter. Een PA-440 met PAN-OS 10.1 vraagt een 10.1-doelbestand als Configcache XML-schema 11.2 levert.
4. Gebruik op de PA-440 **Device → Setup → Operations**, **Import named config snapshot** en **Load named configuration snapshot**. Valideer de candidate in PAN-OS. [PAN-OS Operations](https://docs.paloaltonetworks.com/ngfw/help/10-1/device/device-setup-operations)

De ingelogde GNS3-pagina controleert de XML-structuur en de toestelnaam en downloadt het bestand lokaal. De uploadpagina ontvangt controlemetadata. Bewaar de XML privé, want die kan gevoelige configuratie bevatten.

## Voortgang

Ophalen toont een onbepaalde balk zolang de exporter de switch uitleest en daarna 100% wanneer de volledige config ontvangen en gevalideerd is. Upload toont het aandeel door IOS beantwoorde opdrachten, inclusief `configure terminal` en `end`. Bij een upload met poortcontrole verschijnt 100% na bevestiging van de administratieve poortstand. Een link zonder actieve tegenpoort kan daarbij `down` blijven.

## Gegevens en hosting

Alleen statische appcode staat in deze repository. GNS3 haalt de actuele running via bestaande autorisatie op; gecontroleerde postMessage-overdracht geeft de config uitsluitend aan het geopende tabblad. Geen GNS3-token wordt doorgegeven aan de uploader. De app uploadt config niet naar GitHub en bewaart die niet in URL, localStorage of analytics. Sluiten wist de pagina-inhoud uit de actieve app; dit is geen garantie tegen browserextensies of een gecompromitteerde laptop. GitHub verwerkt gewone hostingverzoeklogs.

De GNS3-bron gebruikt nog de bestaande HTTP/LAN/VPN-route; HTTPS-hosting beveiligt die eerdere stap niet alsnog. Bescherm GitHub-schrijfrechten: wie de gepubliceerde code kan aanpassen, kan de toekomstige werking veranderen.

## Testgrens

De geactiveerde UI is met een fictieve bronconfig en een gesimuleerde switch getest via Web Serial in Chrome. Fysieke USB-seriële tests vallen buiten deze test.

## Voorbereide labconfig

GNS3 kan de pagina een voorbereide uploadconfig geven: bekende console-, enable- en gebruikerswachtwoorden zijn dan op de GNS3-server vervangen door expliciet ingestelde klare labwaarden. De pagina toont dat dit een bewerkte uploadconfig is. Onbekende wachtwoorden/hashes worden niet terugvertaald of gegokt. Het private inlog-/wachtwoordprofiel staat uitsluitend op de GNS3-server en zit niet in deze repository. De voorbereide config zelf bevat gevoelige klare tekst en moet privé blijven. De switch kan secrets na ontvangst zelf weer hashen.

## Stoppen, afsluiten en voortgang

De pagina beheert open-, schrijf- en leesbewerkingen met deadlines. Stop vraagt het afbreken van actieve I/O en het sluiten van de poort aan; er worden daarna geen nieuwe opdrachten gestart. Als een driverbewerking nog niet afgerond is, blijft de afsluiting gevolgd en toont de pagina dat de poort nog wordt vrijgegeven. Opnieuw uploaden is dan geblokkeerd. Eerder verstuurde bytes/toestelwijzigingen worden niet teruggedraaid.

Voortgang en samenvatting tellen dezelfde consoleopdrachten, inclusief configure terminal. De pagina toont het tijdstip waarop de config in dit tabblad is ontvangen en hoe lang dat geleden is; dit is geen garantie dat teamgenoten sindsdien niets aan de bron hebben gewijzigd. Geen harde vervaltijd of automatische herlaadactie toegevoegd.
