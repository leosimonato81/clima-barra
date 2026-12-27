# Clima na Barra

Mostra o clima ao lado do relógio, na barra superior do Ubuntu. Clique para ver as próximas 24 horas e os próximos 3 dias. Não precisa de conta nem de chave.

![O clima ao lado do relógio, com o menu aberto nos temas escuro e claro](print.png)

## Funciona em

- **Ubuntu 23.10 ou mais novo**, ou outro Linux com **GNOME 45 a 50**
- Testado no Ubuntu 26.04 (GNOME 50)

Não funciona no Windows, no macOS nem em outros ambientes, como KDE, XFCE e Cinnamon.

Para ver a sua versão do GNOME, rode `gnome-shell --version`.

## Instalar

```bash
git clone https://github.com/leosimonato81/clima-barra.git
cd clima-barra
./instalar.sh
```

Aperte Enter para detectar a cidade automaticamente ou digite o nome dela. Depois, **encerre a sessão e entre de novo**.

Sem o `git`? Clique em **Code → Download ZIP**, extraia e rode `./instalar.sh` dentro da pasta.

## Cidade errada?

A detecção usa a internet e pode errar. Clique no clima, abra **Localização automática**, busque a sua cidade e escolha. Ela fica lembrada para aquela rede, só no seu computador.

Para mostrar sempre a mesma cidade, desligue **Automática**.

## Como ler a chuva

- **Na barra:** `17h` é a hora em que a chuva passa a ser provável. Uma porcentagem, como `86%`, é a chance já nesta hora.
- **No gráfico:** cada porcentagem é a maior chance dentro do período escrito embaixo, como `15–19h`.

É uma previsão: mesmo com chance alta, pode não chover onde você está.

## Atualizar

Na pasta do projeto, rode os comandos abaixo e entre de novo na sessão. Suas cidades são mantidas.

```bash
git pull
./instalar.sh
```

## Desinstalar

```bash
gnome-extensions disable clima-barra@gtyba
rm -rf ~/.local/share/gnome-shell/extensions/clima-barra@gtyba
```

## Créditos

Projeto original de [@travad404](https://github.com/travad404), adaptado por [@leosimonato81](https://github.com/leosimonato81).

Previsão e busca de cidades: [Open-Meteo](https://open-meteo.com/). Localização pela internet: [ipwho.is](https://ipwho.is/) e [geojs.io](https://www.geojs.io/).
