"""Content-addressed artifact cache (profiles with options.artifactCache): identical requests reuse outputs, anything
else runs the model, and an altered cache entry is never served."""
from __future__ import annotations

import hashlib
import json

from acs_worker import artifact_cache


def edit_request(env, attempt: str, prompt: str = "the product on a cafe table", seed: int = 3, data: bytes = b"\x89PNG\r\n\x1a\nproduct") -> dict:
    sha = env.stage("product_1", data)
    return dict(
        attemptId=attempt,
        profileKey="mock.cached",
        capability="IMAGE_EDIT",
        requiredCapabilities=["IMAGE_EDIT"],
        inputs=[{"role": "source_image", "assetId": "product_1", "sha256": sha}],
        output={"width": 768, "height": 1344},
        parameters={"prompt": prompt, "seed": seed},
    )


def run(client, request: dict) -> tuple[dict, dict, bytes]:
    job_id = client.accept(**request)
    final = client.wait(job_id, ("SUCCEEDED",))[-1]
    metrics = client.get(f"/v1/jobs/{job_id}/metrics").json()
    image = next(a for a in final["artifacts"] if a["role"] == "image")
    ran = (client.settings.cache_jobs_dir / job_id / "runner.stderr.log").exists()
    return metrics["runner"], {"ran": ran, "sha": image["sha256"]}, client.artifact_path(image).read_bytes()


def test_identical_request_is_served_from_cache_without_running(env, client):
    first, a, data_a = run(client, edit_request(env, "a-1"))
    assert first["cacheHit"] is False and a["ran"]
    second, b, data_b = run(client, edit_request(env, "a-2"))
    assert second["cacheHit"] is True and second["cacheKey"] == first["cacheKey"]
    assert not b["ran"], "a cache hit must not start the runner"
    # The cache switch is worker-level: runners reject options they do not know (ltx_mlx), so it is not passed on.
    job_dir = next(d for d in client.settings.cache_jobs_dir.iterdir() if (d / "runner.stderr.log").exists())
    assert "artifactCache" not in json.loads((job_dir / "runner-input.json").read_text())["options"]
    assert data_b == data_a and b["sha"] == a["sha"] == hashlib.sha256(data_a).hexdigest()


def test_any_difference_is_a_miss(env, client):
    base, _, _ = run(client, edit_request(env, "b-1"))
    variants = [dict(seed=4), dict(prompt="the product on a cafe table."), dict(data=b"\x89PNG\r\n\x1a\nother product")]
    for i, change in enumerate(variants):
        metrics, outcome, _ = run(client, edit_request(env, f"b-{i + 2}", **change))
        assert metrics["cacheHit"] is False and outcome["ran"], i
        assert metrics["cacheKey"] != base["cacheKey"]


def test_altered_entry_is_a_miss_and_runs_fresh(env, client):
    first, _, _ = run(client, edit_request(env, "c-1"))
    entry = client.settings.artifact_cache_dir / first["cacheKey"]
    manifest = json.loads((entry / artifact_cache.MANIFEST).read_text())
    name = next(iter(manifest["files"]))
    (entry / name).write_bytes(b"tampered")
    second, outcome, data = run(client, edit_request(env, "c-2"))
    assert second["cacheHit"] is False and outcome["ran"] and data != b"tampered"


def test_profiles_without_the_option_never_touch_the_cache(env, client):
    request = edit_request(env, "d-1")
    request["profileKey"] = "mock.image"
    job_id = client.accept(**request)
    client.wait(job_id, ("SUCCEEDED",))
    metrics = client.get(f"/v1/jobs/{job_id}/metrics").json()
    assert "cacheHit" not in metrics["runner"]
    assert not client.settings.artifact_cache_dir.exists()


def test_key_ignores_input_order_and_the_flag_itself():
    inputs = [{"role": "a", "sha256": "1"}, {"role": "b", "sha256": "2"}]
    k1 = artifact_cache.cache_key("p", "IMAGE_EDIT", {"x": 1, "artifactCache": True}, inputs, {}, {"seed": 1})
    k2 = artifact_cache.cache_key("p", "IMAGE_EDIT", {"x": 1}, list(reversed(inputs)), {}, {"seed": 1})
    assert k1 == k2
    assert k1 != artifact_cache.cache_key("p", "IMAGE_EDIT", {"x": 2}, inputs, {}, {"seed": 1})
