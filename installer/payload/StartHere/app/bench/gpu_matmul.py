# PC Manager benchmark helper: fp16 matmul TFLOPS for N seconds. Prints one JSON line. No downloads.
import json, sys, time
secs = float(sys.argv[1]) if len(sys.argv) > 1 else 15.0
try:
    import torch
    if not torch.cuda.is_available():
        print(json.dumps({"ok": False, "error": "torch has no CUDA"})); sys.exit(0)
    n = 8192
    a = torch.randn(n, n, device="cuda", dtype=torch.float16)
    b = torch.randn(n, n, device="cuda", dtype=torch.float16)
    for _ in range(3):
        c = a @ b
    torch.cuda.synchronize()
    it = 0; t0 = time.perf_counter()
    while time.perf_counter() - t0 < secs:
        for _ in range(10):
            c = a @ b
        torch.cuda.synchronize(); it += 10
    dt = time.perf_counter() - t0
    print(json.dumps({"ok": True, "tflops": 2.0 * n ** 3 * it / dt / 1e12, "n": n, "secs": round(dt, 1),
                      "device": torch.cuda.get_device_name(0), "torch": torch.__version__}))
except Exception as e:
    print(json.dumps({"ok": False, "error": str(e)[:200]}))
