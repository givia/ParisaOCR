"""Line recognition with the bundled ONNX model (CNN + transformer, CTC), on the CPU with ONNX Runtime.

The model reads a whole line without cutting it into letters: a CNN turns every 4-pixel-wide
column of the line image into a feature vector ("frame"), a transformer lets every frame see the
rest of the line, and for each frame a CTC head gives a probability over the alphabet and "blank".
Decoding takes the best class per frame, merges repeats and drops blanks. The model was trained
on lines in display (left-to-right visual) order; each line is turned back into reading order
with its own base direction (parisaocr.bidi).

Same interface as `KrakenReader` (`read`, `read_many`, the mode tags, words with boxes and
confidences), so the pipeline cannot tell them apart. Training code, data and
benchmarks: the ocrfa project (see MODEL_CARD.md).

Speed: lines are grouped by width into small batches (about 2,000 pixels of width in all), and
the model runs with 4 threads. Measured on a Ryzen 9 7950X, a line takes about 8 ms; more threads
are slower, because the work of one batch is too small to share.
"""
import json
import threading

import numpy as np
from PIL import Image

from .bidi import PLACEHOLDER, ZWNJ, to_logical
from .fa_text import canonical
from .kraken_reader import split_lines   # model-independent: a block crop cut into lines
from .reader import Word

MAX_WIDTH = 2400   # widest model input, as in training: longer lines are squeezed to it


class OnnxReader:
    RAW_LINE, SINGLE_LINE, BLOCK = "13", "7", "6"   # the mode tags the pipeline uses

    def __init__(self, model_path, threads=4, max_pixels=2000, allowed=None):
        """ALLOWED: if given, a set of characters decoding is restricted to (the rest of the
        probability goes to the CTC blank, so a letter becomes "nothing" and not its nearest digit)."""
        import onnxruntime as ort

        so = ort.SessionOptions()
        so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        if threads:
            so.intra_op_num_threads = threads
        self.path = str(model_path)
        self.session = ort.InferenceSession(self.path, so, providers=["CPUExecutionProvider"])
        meta = self.session.get_modelmeta().custom_metadata_map
        self.chars = json.loads(meta["alphabet"])          # label k (k >= 1) is chars[k - 1]; 0 is blank
        config = json.loads(meta["config"])
        self.height, self.stride = config.get("height", 64), config.get("stride", 4)
        self.max_pixels = max_pixels
        self.keep = None
        if allowed is not None:
            self.keep = np.zeros(len(self.chars) + 1, dtype=bool)
            self.keep[0] = True
            for k, c in enumerate(self.chars):
                self.keep[k + 1] = c in allowed or (c == PLACEHOLDER and ZWNJ in allowed)
        self.pad_to = 0   # KrakenReader's padding (kraken#810) is not needed here; kept so callers may set it
        self.lock = threading.Lock()

    def describe(self):
        return f"onnx {self.path}"

    def read(self, image_path, mode):
        return self.read_many([(image_path, mode)])[0]

    def read_many(self, items):
        pieces = []   # (item index, piece image, y offset of the piece in the item image)
        for i, (path, mode) in enumerate(items):
            with Image.open(path) as im:
                g = im.convert("L")
            spans = split_lines(g) if mode == self.BLOCK else [(0, g.height)]
            for y0, y1 in spans:
                pieces.append((i, g.crop((0, y0, g.width, y1)), y0))
        read = self._recognize_all([im for _, im, _ in pieces])
        results = [[] for _ in items]
        for (i, _, yoff), words in zip(pieces, read):
            if words:
                results[i].append([Word(w.text, (w.bbox[0], w.bbox[1] + yoff, w.bbox[2], w.bbox[3] + yoff), w.conf)
                                   for w in words])
        return results

    def _input(self, im):
        """Grey, scaled to the model's height with the aspect ratio kept, ink = 1 (as in training)."""
        w, h = im.size
        nw = max(8, min(MAX_WIDTH, round(w * self.height / max(1, h))))
        x = 1.0 - np.asarray(im.resize((nw, self.height), Image.BILINEAR), dtype=np.float32) / 255.0
        return x, nw / max(1, w)

    def _recognize_all(self, images):
        inputs = [self._input(im) for im in images]
        order = sorted(range(len(images)), key=lambda i: inputs[i][0].shape[1])
        out = [None] * len(images)
        batch = []
        for i in order + [None]:
            # narrowest first, so adding line i pads the batch to its width: close it past max_pixels
            if batch and (i is None or (len(batch) + 1) * inputs[i][0].shape[1] > self.max_pixels):
                for j, words in zip(batch, self._run([inputs[j] for j in batch], [images[j] for j in batch])):
                    out[j] = words
                batch = []
            if i is not None:
                batch.append(i)
        return out

    def _run(self, inputs, images):
        w = max(x.shape[1] for x, _ in inputs)
        batch = np.zeros((len(inputs), 1, self.height, w), dtype=np.float32)
        for k, (x, _) in enumerate(inputs):
            batch[k, 0, :, : x.shape[1]] = x
        widths = np.array([x.shape[1] for x, _ in inputs], dtype=np.int64)
        with self.lock:
            logits, frames = self.session.run(None, {"images": batch, "widths": widths})
        z = logits - logits.max(-1, keepdims=True)
        probs = np.exp(z)
        probs /= probs.sum(-1, keepdims=True)
        if self.keep is not None:
            rest = (probs * ~self.keep).sum(-1)
            probs = probs * self.keep
            probs[..., 0] += rest
        return [self._words(p[:n], scale, im) for p, n, (_, scale), im in zip(probs, frames, inputs, images)]

    def _words(self, probs, scale, im):
        """Words of one line in logical order, boxes relative to the line image.

        CTC gives each character the frames where it wins; a character's position is the centre of
        its first frame. A word's box runs from the space before it to the space after it in display
        order (or halfway to the neighbouring character, or the line end), at the line's full height;
        its confidence is the mean of its characters' best probabilities.
        """
        best = probs.argmax(-1)
        disp, xs, conf = [], [], []
        for t, c in enumerate(best):
            if c == 0:
                continue
            if t and best[t - 1] == c:          # the same character continues
                conf[-1] = max(conf[-1], probs[t, c])
                continue
            disp.append(self.chars[c - 1])
            xs.append((t + 0.5) * self.stride / scale)
            conf.append(probs[t, c])
        disp = "".join(disp).replace(PLACEHOLDER, ZWNJ)
        if not disp.strip():
            return []
        width, height = im.size
        logical, order = to_logical(disp)  # order[i]: display index of logical char i
        words, cur = [], []
        for ch, idx in zip(logical, order):
            if ch.isspace():
                if cur:
                    words.append(cur)
                cur = []
            else:
                cur.append((ch, idx))
        if cur:
            words.append(cur)

        def edge(i, step):
            j = i + step
            if not 0 <= j < len(disp):
                return 0 if step < 0 else width
            return xs[j] if disp[j].isspace() else (xs[i] + xs[j]) / 2

        out = []
        for w in words:
            wtext = canonical("".join(c for c, _ in w))
            if not wtext:
                continue
            lo, hi = min(i for _, i in w), max(i for _, i in w)
            x0, x1 = max(0, edge(lo, -1)), min(width, edge(hi, 1))
            c = 100 * float(np.mean([conf[i] for _, i in w]))
            out.append(Word(wtext, (int(round(x0)), 0, int(round(x1)), height), round(c, 1)))
        return out
