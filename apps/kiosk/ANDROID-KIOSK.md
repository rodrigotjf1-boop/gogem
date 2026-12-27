# Modo quiosque no Android

Como o totem fica preso no GoGeM, abre ao ligar e volta sozinho. O preparo de cada totem, com os
comandos, está em `docs/instalacao-totem.md` §8.1.

## 1. O que o build já faz

A pasta `android/` não é versionada (só o manifesto): o `flutter create` gera o projeto e
`tool/preparar-android.sh` põe o que falta. O perfil diz o que cada APK leva:

| | `totem` (loja) | `teste` (celular) | `play` (Google Play) |
|---|---|---|---|
| Tela inicial do Android (`HOME`): abre ao ligar | sim | não | sim |
| Dono do aparelho (`DonoDoAparelho`): instala versão nova sem toque | sim | não | não |
| Permissão de instalar pacotes | sim | sim | não (ERR-058) |

O APK da loja e o da Play saem assinados com a **chave do GoGeM**, e o portão do build reprova a
chave de depuração (LIC-038). Totem com um GoGeM assinado com a chave de depuração (até 0.6.1+32):
`adb uninstall br.com.dms.gogem_kiosk` antes, e parear de novo.

## 2. A tela presa

O totem pareado prende a tela ao abrir (`gogem/kiosk`, em `tool/kiosk_mainactivity.kt`):

- **Sem o preparo**, é a "tela fixada" do Android: ele pede um OK, e segurar Voltar + Visão geral
  solta.
- **Dono do aparelho**, prende em silêncio e sem saída. Só aparecem por cima o pinpad da Elgin e,
  enquanto a pergunta está aberta, a janela do Android que libera a impressora trocada
  (`tool/kiosk_dono_do_aparelho.kt`).

Com a tela presa, o que não é o GoGeM não abre (erro 101 do `am start`). Para mexer no aparelho use
o painel do totem: **SAIR DO MODO KIOSK**. O `am task lock stop` do ADB solta a tela fixada, mas não
a do dono do aparelho.

O nome da classe `DonoDoAparelho` não muda: o Android guarda o papel por ele, e o totem que
recebesse uma versão sem ela voltaria a pedir o toque. O app, a publicação no Console e o build
recusam o APK da loja sem a classe.

## 3. Totem sem o preparo: fechar as saídas

Reversível com `enable`:

```bash
adb shell cmd package set-home-activity br.com.dms.gogem_kiosk/.MainActivity
for p in com.android.launcher3 com.android.settings com.android.vending \
         com.android.chrome com.android.documentsui com.anydesk.anydeskandroid; do
  adb shell pm disable-user --user 0 $p || true
done
```

Com o `com.android.settings` desativado, o SAIR DO MODO KIOSK não tem o que abrir e só reinicia o
app.

## 4. Volta sozinho

O GoGeM é a tela inicial: se ele quebra, o Android o abre de novo. Depois de uma versão nova é igual,
e no dono do aparelho o próprio app também se abre (`AtualizacaoConcluida`): sem esse papel, o Android
não deixa um app fechado abrir uma tela.

A tela é solta antes da troca de versão (`soltarParaInstalar`). Com ela presa, a trava fica sem dono, o
Android não consegue abrir mais nada e reinicia sozinho cerca de 1 minuto depois: era assim até a 0.6.13
(ERR-087). O dono do aparelho solta antes de entregar o arquivo. Nos demais, quem avisa é o andamento da
instalação, logo depois do toque em Instalar: a resposta da pergunta (`onActivityResult`) às vezes chega
depois de o Android já ter fechado o app.

## 5. A prova

`.github/workflows/totem-atualiza-sozinho.yml` liga um Android 11 no emulador e confere tudo isto a
cada mudança no app: a atualização com e sem o toque, a tela presa antes e depois, o arquivo errado
recusado, o totem desligado e ligado, a manutenção e a devolução. O emulador não tem a impressora,
a maquininha nem os serviços do Google: esses se provam no totem.
