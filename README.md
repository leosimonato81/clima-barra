# Clima na Barra

Extensão do GNOME Shell que mostra o clima ao lado do relógio, na barra superior. Não precisa de conta nem de chave de API.

## O que mostra

**Na barra:** o ícone do tempo e a temperatura. Se houver chuva provável nas próximas 6 horas, aparece também o horário.

**Ao clicar:**

- condição atual, sensação térmica, máxima e mínima
- um resumo da chuva, como "Pode chover entre 16h e 19h"
- gráfico das próximas 24 horas, com temperatura e chance de chuva
- previsão dos próximos 3 dias

As cores e a fonte seguem o tema do sistema, claro ou escuro. O relógio continua no centro da tela, mesmo com a dock lateral do Ubuntu.

## Requisitos

- GNOME Shell 45 a 50 (testada somente no 50, no Ubuntu 26.04)
- `python3`, usado pelo instalador

## Instalar ou atualizar

Na pasta do projeto:

```bash
./instalar.sh
```

Na primeira vez, aperte Enter para detectar a localização automaticamente ou digite uma cidade fixa. Depois, **encerre a sessão e entre de novo**.

Para atualizar, rode o mesmo comando. A localização e as cidades lembradas são mantidas.

## Localização

A detecção automática usa o endereço IP, que indica onde fica o provedor de internet. Por isso, a cidade pode sair errada, principalmente com VPN.

| Para | Faça |
|---|---|
| Corrigir a cidade | Clique no clima, abra **Localização automática**, busque a cidade e escolha. Ela será usada sempre que você estiver nessa rede. |
| Mostrar sempre a mesma cidade | Desligue **Automática** e escolha a cidade. |
| Desfazer uma correção | Use **Esquecer a cidade desta rede**. |

No roteador do celular, a cidade lembrada pode ficar desatualizada, porque a rede viaja com você.

## Privacidade

- As coordenadas da cidade são enviadas ao Open-Meteo para obter a previsão, e o texto da busca, para encontrar cidades.
- No modo automático, a extensão consulta o ipwho.is ou o geojs.io, que veem o seu IP. Em redes com a cidade corrigida, essa consulta não é feita.
- As redes lembradas ficam só no computador, no arquivo `config.json` da extensão instalada.

## Ajustes no código

As opções ficam no início de [`extension.js`](clima-barra@gtyba/extension.js):

| Opção | Padrão | Função |
|---|---|---|
| `PANEL_INDEX` | `0` | `0` à esquerda do relógio, `1` à direita |
| `REFRESH_MINUTES` | `15` | intervalo entre atualizações |
| `RAIN_LIKELY` | `50` | chance (%) a partir da qual a chuva é considerada provável |
| `RAIN_HINT_HOURS` | `6` | antecedência do aviso de chuva na barra |

Depois de alterar, rode `./instalar.sh` e entre de novo na sessão.

## Desinstalar

```bash
gnome-extensions disable clima-barra@gtyba
rm -rf ~/.local/share/gnome-shell/extensions/clima-barra@gtyba
```

## Dados

Previsão e busca de cidades: [Open-Meteo](https://open-meteo.com/). Localização por IP: [ipwho.is](https://ipwho.is/) e [geojs.io](https://www.geojs.io/).
