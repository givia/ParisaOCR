"""Put the page's models in place: web/models/ gets the bundled recognizer and line detector, a float
copy of the recognizer for WebGPU, and recognizer.json the recognizer's alphabet and configuration
(onnxruntime-web cannot read an ONNX file's metadata). Run after changing a model:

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


def main():
    OUT.mkdir(exist_ok=True)
    for name in (RECOGNIZER, DETECTOR):
        shutil.copyfile(MODELS / name, OUT / name)
    dequantize(MODELS / RECOGNIZER, OUT / GPU_RECOGNIZER)
    meta = onnxruntime.InferenceSession(str(MODELS / RECOGNIZER), providers=["CPUExecutionProvider"]).get_modelmeta().custom_metadata_map
    info = {"model": RECOGNIZER, "gpuModel": GPU_RECOGNIZER, "detector": DETECTOR,
            "alphabet": json.loads(meta["alphabet"]), "config": json.loads(meta["config"])}
    (OUT / "recognizer.json").write_text(json.dumps(info, ensure_ascii=False), encoding="utf-8")
    return OUT


if __name__ == "__main__":
    for p in sorted(main().iterdir()):
        print(f"{p.relative_to(ROOT)}  {p.stat().st_size / 1e6:.1f} MB")
