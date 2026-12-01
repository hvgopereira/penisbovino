# Versões do site

| Versão | Commit | O que é |
|---|---|---|
| Original | `a01bd37` | Site como era antes das mudanças |
| Versão 1 (refresh) | `27aa78c` | Mesmo layout, visual mais coerente e otimizações |
| Versão 2 (redesign) | `16381ae` | Layout estilo interface de RPG (não aprovado, guardado só como referência) |
| Versão 3 (atual) | último commit da branch | Versão 1 refinada: tamanhos compactos, espaçamento, animações, carrossel corrigido |

## Voltar para uma versão anterior

Para só **ver** uma versão antiga (sem apagar nada):

```bash
git checkout 27aa78c
```

Para voltar ao estado atual depois:

```bash
git checkout claude/epic-knuth-khqio4
```

Para **trazer de volta** os arquivos da versão 1 como uma nova alteração (o histórico continua guardado):

```bash
git checkout 27aa78c -- index.html styles.css script.js
git commit -m "Volta para a versão 1"
```
