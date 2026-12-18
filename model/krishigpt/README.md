# 🌾 KrishiGPT — a small agricultural language model built from scratch

Everything here is written and trained from zero: our own tokenizer, our own transformer code,
our own training loop, our own weights. No pretrained model is used.

## Files
| File | Step | What it does |
|---|---|---|
| `prepare_data.py` | 1 | Kisan Call Centre Q&A → cleaned training data + held-out test set |
| `tokenize_data.py` | 2 | Trains our SentencePiece BPE tokenizer (16k vocab, Devanagari-aware) and encodes the data |
| `model.py` | — | The GPT-style decoder-only transformer (attention, MLP, LayerNorm, generation) |
| `train.py` | 3 | `--mode pretrain` (next-token prediction) and `--mode sft` (answer-only loss) |
| `chat.py` | 4 | Ask KrishiGPT questions |
| `evaluate.py` | 5 | Perplexity, ROUGE-L, chrF, keyword recall; also scores other systems' answers for comparison |
| `KrishiGPT_Kaggle.ipynb` | all | One notebook with all of the above — upload to Kaggle and *Run All* |

## Run on Kaggle (free GPU)
1. kaggle.com → **Create → New Notebook** → **File → Import Notebook** → upload `KrishiGPT_Kaggle.ipynb`
2. Right panel: **Accelerator → GPU T4 x2**, **Internet → On** (needs a phone-verified Kaggle account)
3. **Run All** (≈ 1–1.5 h). Download `krishigpt_results.zip` from the Output panel.

## Model sizes (`--preset`)
| preset | layers | heads | width | context | params (16k vocab) | use |
|---|---|---|---|---|---|---|
| tiny | 2 | 2 | 64 | 128 | ~1M | laptop smoke test |
| small | 6 | 6 | 384 | 256 | ~17M | **default, Kaggle T4** |
| base | 8 | 8 | 512 | 512 | ~34M | longer run, better quality |

## Prompt format (training, chat and evaluation all use it)
```
<|q|> [Crop] farmer question <|a|> answer <|end|>
```

## Thesis comparison table (fill after running)
| System | Params | Trained by us | Perplexity ↓ | ROUGE-L ↑ | chrF ↑ | Keyword recall ↑ |
|---|---|---|---|---|---|---|
| Generic baseline answer | — | — | — | | | |
| **KrishiGPT-small (ours, from scratch)** | ~17M | yes | | | | |
| Fine-tuned Qwen2.5-3B (LoRA) | 3B | fine-tuned only | | | | |
| Gemini (API) | — | no | — | | | |

Score Gemini/Qwen answers with `python evaluate.py --compare their_answers.csv --name gemini` (CSV columns `query,answer`).

## Honest limitations (say these in the viva)
- KCC answers are short and noisy; the model inherits their style and gaps.
- A ~17M-parameter model learns common patterns but makes factual mistakes; it is a research model,
  not a replacement for expert advice. In the app it runs alongside a large model and is labelled experimental.
- Banned/restricted pesticides are filtered out of the training data.
