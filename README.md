# PChat - Visual AI Chat Assistant

A **graphical ChatGPT** that explains concepts while drawing dynamic visualizations on a virtual canvas. Ask any question and get an answer with real-time graphics, animations, and step-by-step demonstrations.

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-blue)](https://www.typescriptlang.org/)
[![React](https://img.shields.io/badge/React-18.x-61dafb)](https://react.dev/)
[![Vite](https://img.shields.io/badge/Vite-5.x-646cff)](https://vitejs.dev/)

[English](./README.md) | [中文](./README_zh.md)

## ✨ Features

- **Universal Domain Support** - Ask questions from any field (math, physics, history, programming, etc.)
- **Visual Explanations** - AI draws diagrams, charts, flowcharts, and geometric shapes while explaining
- **Dynamic Animations** - Smooth fade, move, scale, and draw animations for visual feedback
- **Model-Driven Layout** - The LLM decides where every node goes; a local corrector only fixes what text metrics force it to (box sizing, overlap, edge-label placement)
- **Annotation System** - Automatic labeling and annotation of nodes, edges, and angles
- **Multi-turn Conversations** - Continue asking follow-up questions with canvas state preservation
- **Playback Controls** - Step-by-step playback with play, pause, forward, and backward controls

## 🎬 Demo

[![Demo Video](https://img.shields.io/badge/Demo-Bilibili-red?style=flat-square)](https://www.bilibili.com/video/BV1ofQtBTEfx/)

## 🚀 Quick Start

### Prerequisites

- Node.js 18+
- OpenAI-compatible LLM API key

### Installation

```bash
git clone https://github.com/pchat/pchat.git
cd pchat
npm install
```

### Configuration

Create a `.env` file based on `.env.example`:

```env
VITE_LLM_API_KEY=your_api_key_here
VITE_LLM_BASE_URL=https://api.example.com/v1
VITE_LLM_MODEL=your-model-name
```

### Development

```bash
npm run dev
```

### Build

```bash
npm run build
npm run preview
```

## 🏗️ Architecture

```
┌─────────────────────────────────────────────────────────┐
│                    User Interaction                     │
└─────────────────────┬───────────────────────────────────┘
                      │
┌─────────────────────▼───────────────────────────────────┐
│                      Zustand Store                      │
│              (messages, DSL, step cursor)               │
└─────────────────────┬───────────────────────────────────┘
                      │
┌─────────────────────▼───────────────────────────────────┐
│                     Prompt Builder                      │
│                 (buildDSLSystemPrompt)                  │
└─────────────────────┬───────────────────────────────────┘
                      │
┌─────────────────────▼───────────────────────────────────┐
│                OpenAI-compatible LLM API                │
└─────────────────────┬───────────────────────────────────┘
                      │
┌─────────────────────▼───────────────────────────────────┐
│                  Streaming JSON Parser                  │
│              (incremental step extraction)              │
└─────────────────────┬───────────────────────────────────┘
                      │
┌─────────────────────▼───────────────────────────────────┐
│                   DSL Post-processor                    │
│              (normalize / dedupe / repair)              │
└─────────────────────┬───────────────────────────────────┘
                      │
┌─────────────────────▼───────────────────────────────────┐
│                    Layout Corrector                     │
│          (text metrics, overlap, edge labels)           │
└─────────────────────┬───────────────────────────────────┘
                      │
┌─────────────────────▼───────────────────────────────────┐
│                      Render Engine                      │
│             (SVG canvas, step player, TTS)              │
└─────────────────────┬───────────────────────────────────┘

## 📁 Project Structure

```
src/
├── components/           # React components
├── config/               # App + prompt / promptTune config
├── engines/              # Layout correction, step player
├── evaluator/            # DSL scoring, batch pipeline, prompt tune
├── hooks/
├── i18n/
├── services/
├── stores/
├── types/
├── utils/                # DSL post-process, label metrics, parsers
├── App.tsx
└── main.tsx
evaluator/
├── benchmarkCases.ts     # Benchmark questions
├── fixtures/             # Sample DSL fixtures
└── results/              # Eval outputs (gitignored)
scripts/
├── eval-dsl.ts           # Score one DSL file
├── eval-batch.ts         # Batch benchmark
├── eval-svg-ab.ts        # A/B: DSL pipeline vs direct SVG output
└── eval-tune.ts          # Prompt auto-tune loop
```

## 🛠️ Tech Stack

| Technology | Version | Purpose |
|------------|---------|---------|
| React | 18.x | UI Framework |
| TypeScript | 5.x | Type Safety |
| Zustand | 4.x | State Management |
| Vite | 5.x | Build Tool |
| i18next | 26.x | Internationalization |

## 🔧 Layout

Layout is one responsibility of the model and one of the codebase:

1. **The model owns placement.** It emits `x`/`y` for every node and is asked to
   estimate label width itself (Chinese ≈ 1.0× font size, Latin ≈ 0.6×, box
   width ≥ text + 24px). There are no fixed layout templates — geometry,
   flowcharts, networks and bar charts all come from the same `x`/`y`.
2. **`LayoutOptimizer` only corrects.** It never invents a layout. It runs after
   the model output and does four things:
   - expands a box when the declared `size` cannot fit the label text
     (`getNodeBox`, the single source of truth shared with the renderer and the
     evaluator);
   - separates overlapping boxes with 6px of clearance, but deliberately leaves
     alone nodes that never appear in the same step, so "same position, swap via
     `remove`" animations do not jump;
   - opens a lane between two nodes when the connecting edge carries a label;
   - clamps everything into the 800×500 canvas.

Edge labels are placed by `placeEdgeLabel`: it samples positions along the edge
(0.5 / 0.38 / 0.62 / 0.26 / 0.74), takes the one with the least overlap, and
escapes along the edge normal when none is clean. Renderer and evaluator call
the same function, so a score always matches what is actually drawn.

## 🧪 DSL Evaluator

Offline tooling to score LLM-generated visualization DSL (parse / schema / semantic / layout / pedagogy), batch-run benchmark questions, and iteratively tune the system prompt.

### Layout checks

Scoring first runs the same `LayoutOptimizer` and `placeEdgeLabel` pass as the
renderer, so layout fixes made in code are reflected in the score. It then
reports:

- **Node label overlap** (`LABEL_OVERLAP`)
- **Nodes too close** (`NODE_TOO_CLOSE`) — measured as the gap between node
  boxes rather than an absolute center distance
- **Edge label overlap** (`EDGE_LABEL_OVERLAP`)
- **Edge ↔ node label overlap** (`EDGE_NODE_LABEL_OVERLAP`)

### Commands

Requires a configured `.env` (same LLM settings as the app).

```bash
# Score a single DSL file (or --stdin)
npm run eval:dsl -- path/to/dsl.json
npm run eval:dsl -- path/to/dsl.json --json

# Full benchmark (13 cases) → writes under evaluator/results/
npm run eval:batch
npm run eval:batch -- --quick          # subset of cases
npm run eval:batch -- --open           # open-ended cases only
npm run eval:batch -- tcp              # single case by id
npm run eval:batch -- --no-retry

# Auto-tune prompt params from eval issues (default up to 5 iterations)
npm run eval:tune
TUNE_MAX_ITERATIONS=3 npm run eval:tune
npm run eval:tune -- --quick
```

### Layout

| Path | Role |
|------|------|
| `src/evaluator/` | Core scoring, pipeline, metrics, prompt tune analyzer |
| `src/config/promptTune.ts` | Tunable prompt / post-process defaults |
| `evaluator/benchmarkCases.ts` | Benchmark questions |
| `evaluator/fixtures/` | Static sample DSL for local checks |
| `evaluator/results/` | Run outputs (`batch-*`, `tune-*`); **gitignored** |
| `scripts/eval-*.ts` | CLI entrypoints |

Each batch/tune run creates a directory like `evaluator/results/batch-<promptHash>-<timestamp>/` with `report.json` and `raw/*.txt` + `raw/*.processed.json`.

## 📖 Key Concepts

### DSL (Domain Specific Language)

The AI generates a custom DSL format that describes:

- Nodes (shapes, labels, positions)
- Edges (connections between nodes)
- Steps (sequential drawing instructions)
- Annotations (labels and markers)

### Animation System

Supports multiple animation types:

- `fade` - Opacity transitions
- `move` - Position changes
- `scale` - Size transformations
- `draw` - Line drawing effects

## 📄 License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

## 🙏 Acknowledgments

- [OpenAI](https://openai.com/) for the Chat Completions API format
- All contributors and users of this project
