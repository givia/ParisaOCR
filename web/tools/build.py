"""Put the page's models in place: web/models/ gets the bundled recognizer and line detector, a float
copy of the recognizer for WebGPU, recognizer.json the recognizer's alphabet and configuration
(onnxruntime-web cannot read an ONNX file's metadata), and roles.json + roles.bin the EPUB converter's
line-role models (parisaocr/models/roles/*.npz, read by web/js/ebook/roles.js). Run after changing a model:

    uv run --with onnx python web/tools/build.py
"""
import json
import pathlib
import shutil

import numpy as np
import onnx
import onnxruntime
from onnx import numpy_helper

ROOT = pathlib.Path(__file__).resolve().parents[2]
MODELS = ROOT / "parisaocr" / "models"
OUT = ROOT / "web" / "models"
RECOGNIZER, DETECTOR = "parisaocr-fa-0.2.onnx", "ppocrv6-det-small.onnx"
GPU_RECOGNIZER = "parisaocr-fa-0.2.gpu.onnx"


def dequantize(src, dst):
    """The int8 recognizer as a float model, for WebGPU (which runs int8 operators slowly, on the CPU):
    quantized weights become float initializers with the values the int8 model uses, and each
    QuantizeLinear -> DequantizeLinear pair on an activation is dropped."""
    m = onnx.load(src)
    g = m.graph
    inits = {i.name: i for i in g.initializer}
    rename, drop, new = {}, set(), []
    producer = {o: n for n in g.node for o in n.output}
    for n in g.node:
        if n.op_type != "DequantizeLinear":
            continue
        x, scale, zero = (list(n.input) + [""])[:3]
        if x in inits:
            q = numpy_helper.to_array(inits[x]).astype(np.float64)
            s = numpy_helper.to_array(inits[scale]).astype(np.float64)
            z = numpy_helper.to_array(inits[zero]).astype(np.float64) if zero else np.zeros_like(s)
            axis = next((a.i for a in n.attribute if a.name == "axis"), 1)
            if s.ndim == 1 and s.size > 1:  # per channel
                shape = [1] * q.ndim
                shape[axis] = s.size
                s, z = s.reshape(shape), z.reshape(shape)
            new.append(numpy_helper.from_array(((q - z) * s).astype(np.float32), n.output[0]))
            drop.add(id(n))
        elif producer.get(x) is not None and producer[x].op_type == "QuantizeLinear":
            rename[n.output[0]] = producer[x].input[0]
            drop.update((id(n), id(producer[x])))
        else:
            raise ValueError(f"unexpected DequantizeLinear input {x}")
    keep = [n for n in g.node if id(n) not in drop]
    for n in keep:
        for k, name in enumerate(n.input):
            n.input[k] = rename.get(name, name)
    for o in g.output:
        o.name = rename.get(o.name, o.name)
    used = {i for n in keep for i in n.input}
    del g.node[:]
    g.node.extend(keep)
    rest = [i for i in g.initializer if i.name in used]
    del g.initializer[:]
    g.initializer.extend(rest + new)
    onnx.checker.check_model(m)
    onnx.save(m, dst)


ROLE_MODELS = ["role", "note", "heading", "start", "level"]  # roles.MODELS


def roles(src, out):
    """The line-role tree ensembles (roles.Forest's .npz files) for the browser: roles.json the models'
    names, classes, baselines and metadata, and where each one's nodes lie in roles.bin. Per model, for
    its trees x nodes (row-major, as in the .npz): float64 the threshold of a split node or the value of
    a leaf, then four uint8 arrays: the feature of a split node (255 for a leaf), left, right, and
    whether a missing value goes left. Each model's part starts at a multiple of 8 bytes."""
    info, parts, at = {}, [], 0
    for name in ROLE_MODELS:
        path = src / f"{name}.npz"
        if not path.exists():
            continue
        d = np.load(path, allow_pickle=False)
        leaf, feature, left, right = d["leaf"], d["feature"], d["left"], d["right"]
        n_trees, n_nodes = leaf.shape
        if n_nodes > 255 or len(d["names"]) >= 255:
            raise ValueError(f"{path}: too many nodes or features for roles.bin's uint8 indices")
        num = np.where(leaf, d["value"], d["threshold"]).astype("<f8")
        cols = [np.where(leaf, 255, feature), np.where(leaf, 0, left), np.where(leaf, 0, right), d["missing_left"]]
        data = num.tobytes() + b"".join(c.astype(np.uint8).tobytes() for c in cols)
        data += b"\0" * (-len(data) % 8)
        info[name] = {"names": [str(n) for n in d["names"]], "classes": d["classes"].tolist(),
                      "labels": [str(s) for s in d["labels"]] if "labels" in d else None,
                      "baseline": d["baseline"].astype(np.float64).ravel().tolist(), "k": int(d["k"]),
                      "meta": {key: str(d[key]) for key in ("version", "trained", "books", "labeller") if key in d},
                      "trees": int(n_trees), "nodes": int(n_nodes), "offset": at}
        parts.append(data)
        at += len(data)
    (out / "roles.bin").write_bytes(b"".join(parts))
    (out / "roles.json").write_text(json.dumps(info), encoding="utf-8")


def main():
    OUT.mkdir(exist_ok=True)
    for name in (RECOGNIZER, DETECTOR):
        shutil.copyfile(MODELS / name, OUT / name)
    dequantize(MODELS / RECOGNIZER, OUT / GPU_RECOGNIZER)
    meta = onnxruntime.InferenceSession(str(MODELS / RECOGNIZER), providers=["CPUExecutionProvider"]).get_modelmeta().custom_metadata_map
    info = {"model": RECOGNIZER, "gpuModel": GPU_RECOGNIZER, "detector": DETECTOR,
            "alphabet": json.loads(meta["alphabet"]), "config": json.loads(meta["config"])}
    (OUT / "recognizer.json").write_text(json.dumps(info, ensure_ascii=False), encoding="utf-8")
    roles(MODELS / "roles", OUT)
    return OUT


if __name__ == "__main__":
    for p in sorted(main().iterdir()):
        print(f"{p.relative_to(ROOT)}  {p.stat().st_size / 1e6:.1f} MB")
