"""Shrink the trained reader to 4-bit weights (299 MB -> 108 MB) while keeping its accuracy; plain 8-bit lost it.
Usage: shrink_reader.py <trained dir> <site-packages> 4 <output dir> 4
(4 bits; the last 4 lets the runtime calculate in 8-bit, about three times faster.) Needs onnx, onnx_ir, onnxruntime."""
import sys,os,shutil
sys.path.insert(0,sys.argv[2])
import onnx,onnxruntime
from onnxruntime.quantization import matmul_nbits_quantizer as q
print('ort',onnxruntime.__version__)
src=sys.argv[1]; bits=int(sys.argv[3]); out=sys.argv[4]
os.makedirs(out+'/tok',exist_ok=True); shutil.copy(src+'/reader.json',out); shutil.copy(src+'/tok/tokenizer.json',out+'/tok/')
m=onnx.load(src+'/reader.q8.onnx')
z=q.MatMulNBitsQuantizer(m,block_size=32,is_symmetric=(bits==8),accuracy_level=int(sys.argv[5]),bits=bits); z.process()
onnx.save(z.model.model,out+'/reader.q8.onnx')
import collections; print(bits,round(os.path.getsize(out+'/reader.q8.onnx')/1e6),'MB',collections.Counter(n.op_type for n in z.model.model.graph.node if 'MatMul' in n.op_type or n.op_type=='Gemm'))
