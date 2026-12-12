"""Validate design artifacts and exercise policy fixtures without network or inference."""
from collections import Counter
from copy import deepcopy
from pathlib import Path
import csv
import json

from jsonschema import Draft202012Validator, FormatChecker

ROOT = Path(__file__).resolve().parent


def read(stem):
    return json.loads((ROOT / (stem + ".json")).read_text())


def read_csv(name):
    with (ROOT / name).open(encoding="utf-8-sig", newline="") as file:
        return list(csv.DictReader(file))


def validator(schema, definition=None):
    if definition:
        schema = {"$defs": schema["$defs"], "$ref": f"#/$defs/{definition}"}
    return Draft202012Validator(schema, format_checker=FormatChecker())


def reject(checker, base, mutate):
    candidate = deepcopy(base)
    mutate(candidate)
    assert not checker.is_valid(candidate), candidate


def check_contracts(schemas):
    project = validator(schemas["project"])
    storyboard = validator(schemas["script"])
    product = validator(schemas["product"])
    examples = read("project.examples")
    for example in examples.values():
        project.validate(example)
    script = read("script.example")
    storyboard.validate(script)
    product.validate(read("product.example"))

    for key, mutate in [
        ("affiliate_ugc", lambda x: x["input"].pop("affiliateLinkId")),
        ("affiliate_ugc", lambda x: x["input"].pop("offerSnapshotId")),
        ("entertainment_dance", lambda x: x.update(allowCloudFallback=True)),
        ("own_product", lambda x: x.update(autoPublish=True)),
        ("client_dance", lambda x: x["input"].pop("motionAssetId")),
        ("client_dance", lambda x: x["input"].pop("clientId")),
        ("entertainment_drama", lambda x: x["input"].update(productId="test")),
        ("own_product", lambda x: x["input"].pop("productVersionId")),
        ("affiliate_ugc", lambda x: x["input"].pop("presenterType")),
        ("own_product", lambda x: x.update(engine="STORY")),
    ]:
        reject(project, examples[key], mutate)

    offset, seen = 0, set()
    for scene in script["scenes"]:
        assert scene["startMs"] == offset and scene["sceneId"] not in seen, scene
        seen.add(scene["sceneId"])
        offset += scene["durationMs"]
    assert offset == script["durationMs"] == examples["own_product"]["durationSec"] * 1000
    assert {"OWN_PRODUCT", "AFFILIATE", "CLIENT_AD", "ENTERTAINMENT"} <= {
        example["purpose"] for example in examples.values()
    }
    assert {"DANCE", "DRAMA", "MINIATURE", "UGC"} <= {
        example["format"] for example in examples.values()
    }
    return examples


def check_execution_examples(schemas, projects, profiles):
    schema = schemas["execution-profile"]
    example = read("execution-profile.example")
    overlay = example["projectRouting"]
    project = projects[overlay["projectExample"]]
    assert schema["$defs"]["projectRouting"] == schemas["project"]["$defs"]["routingPolicy"]
    assert schema["$defs"]["sceneExecution"] == schemas["script"]["$defs"]["sceneExecution"]
    routing = validator(schemas["project"], "routingPolicy")
    scene = validator(schemas["script"], "sceneExecution")
    routing.validate(overlay["routing"])
    reject(routing, overlay["routing"], lambda x: x.update(policy="UNKNOWN"))
    scene_by_id = {item["sceneId"]: item for item in example["sceneExecutions"]}
    assert len(scene_by_id) == len(example["sceneExecutions"])
    for item in scene_by_id.values():
        scene.validate(item)
    reject(scene, scene_by_id["dance_replace"], lambda x: x.pop("maskAssetId"))
    reject(scene, scene_by_id["ugc_intro"], lambda x: x.pop("audio"))

    route_ids = set()
    for route in overlay["routing"]["scenes"]:
        assert route["sceneId"] not in route_ids
        route_ids.add(route["sceneId"])
        assert route["maxCostKrw"] <= project["maxCostKrw"]
        assert set(scene_by_id[route["sceneId"]]["requiredCapabilities"]) <= set(
            profiles[route["profileKey"]]["capabilities"]
        )
    worker = schemas["local-worker"]
    for kind in ("worker", "jobRequest", "jobStatus"):
        validator(worker, kind).validate(example[kind])
    reject(validator(worker), example["worker"], lambda x: x.update(maxConcurrency=2))
    reject(validator(worker, "jobRequest"), example["jobRequest"],
           lambda x: x.update(executionMode="CLOUD_ONLY"))
    reject(validator(worker, "jobStatus"), example["jobStatus"],
           lambda x: x.update(artifacts=[]))
    job = example["jobRequest"]
    assert job["capability"] in job["requiredCapabilities"]
    assert set(job["requiredCapabilities"]) <= set(profiles[job["profileKey"]]["capabilities"])
    assert {"character_image", "approved_audio"} == {asset["role"] for asset in job["inputs"]}
    assert example["jobStatus"]["attemptId"] == job["attemptId"]
    return len(scene_by_id) + 4


def check_workflow(routes):
    manifest = read("workflow-template.example")
    legacy_nodes = set()
    for node in manifest["nodes"]:
        assert node["key"] not in legacy_nodes and set(node["dependsOn"]) <= legacy_nodes
        legacy_nodes.add(node["key"])
    workflow = manifest["design"]
    assert workflow["version"] == manifest["designVersion"]
    nodes = {}
    for node in workflow["nodes"]:
        assert node["key"] not in nodes and set(node["dependsOn"]) <= nodes.keys(), node
        for group in node.get("routeCapabilities", []):
            assert group and set(group) <= routes.keys(), node
        nodes[node["key"]] = node

    common = {"validate", "rights", "plan", "storyboard", "assets", "scene_qa", "render", "final_qa", "approval"}
    commercial = {"product_snapshot", "claims", "ad_qa"}
    mandatory = {
        "generate": {"assets"},
        "motion": {"assets", "rights"},
        "replacement": {"assets", "rights"},
        "fit_audio": {"audio"},
        "audio_to_video": {"assets", "fit_audio", "rights"},
        "lipsync_source": {"assets", "fit_audio", "rights"},
        "lipsync": {"assets", "fit_audio", "rights"},
        "composite": {"assets"},
        "approval": {"final_qa"},
    }
    for preset, members in workflow["presets"].items():
        active = set(members)
        assert len(active) == len(members) and common <= active <= nodes.keys(), preset
        order = {key: i for i, key in enumerate(members)}
        for key in active:
            node = nodes[key]
            assert all(order[dep] < order[key] for dep in set(node["dependsOn"]) & active), (preset, key)
            assert mandatory.get(key, set()) <= active, (preset, key)
        assert len(active & set(workflow["exclusivePrimaryNodes"])) == (preset != "PRODUCT_STATIC"), preset
        if preset.startswith(("PRODUCT_", "UGC_")):
            assert commercial <= active, preset
        else:
            assert not commercial & active, preset
    assert legacy_nodes <= nodes.keys()
    assert nodes["publish"]["dependsOn"] == ["preflight"] and nodes["preflight"]["dependsOn"] == ["approval"]
    return len(nodes), len(workflow["presets"])


def check_registry(registry, profile_schema):
    legacy = {model["key"]: model for model in registry["models"]}
    assert len(legacy) == len(registry["models"]) and all(not m["enabled"] for m in legacy.values())
    for keys in registry["routingCandidates"].values():
        assert set(keys) <= legacy.keys()

    checker = validator(profile_schema, "profile")
    profiles = registry["executionProfiles"]
    for key, profile in profiles.items():
        checker.validate(profile)
        assert not profile["productionEnabled"], key
        assert set(profile["capabilities"]) <= set(profile["modelCapabilities"]), key
        assert set(profile["fallbackModels"]) <= profiles.keys() - {key}, key
        for fallback in profile["fallbackModels"]:
            assert set(profile["capabilities"]) & set(profiles[fallback]["capabilities"]), (key, fallback)
        low, high = profile["minDurationSec"], profile["maxDurationSec"]
        assert low is None or high is None or low <= high, key
    routes = registry["designRoutingCandidates"]
    for capability, keys in routes.items():
        assert len(keys) == len(set(keys)), capability
        for key in keys:
            assert key in profiles and capability in profiles[key]["capabilities"], (capability, key)
    assert "MOTION_TRANSFER" not in profiles["ltx25.mlx.q4"]["capabilities"]
    assert "AUDIO_TO_VIDEO" not in profiles["ltx25.mlx.q4"]["capabilities"]
    assert "CHARACTER_REPLACEMENT" not in profiles["wan22.animate.mlx.move"]["capabilities"]
    reject(checker, profiles["ltx25.mlx.q4"], lambda x: x.update(productionEnabled=True))
    return legacy, profiles, routes


def check_policy_fixtures(profiles):
    # This truth table tests the design gates with synthetic approvals and qualification flags.
    # Production decisions belong to the future router, not this script.
    cases = [
        ("LOCAL_ONLY", "ltx25.api.fast", {"IMAGE_TO_VIDEO"}, True, True, True, True, True, False, False),
        ("LOCAL_ONLY", "ltx25.mlx.q4", {"IMAGE_TO_VIDEO"}, False, False, False, True, True, False, True),
        ("CLOUD_ONLY", "ltx25.mlx.q4", {"IMAGE_TO_VIDEO"}, False, False, False, True, True, False, False),
        ("CLOUD_ONLY", "ltx25.api.fast", {"IMAGE_TO_VIDEO"}, False, False, True, True, True, False, True),
        ("HYBRID", "ltx25.api.fast", {"IMAGE_TO_VIDEO"}, True, False, True, True, True, False, False),
        ("HYBRID", "ltx25.api.fast", {"IMAGE_TO_VIDEO"}, False, True, True, True, True, False, False),
        ("HYBRID", "ltx25.api.fast", {"IMAGE_TO_VIDEO"}, True, True, False, True, True, False, False),
        ("HYBRID", "ltx25.api.fast", {"IMAGE_TO_VIDEO"}, True, True, True, False, True, False, False),
        ("HYBRID", "ltx25.api.fast", {"IMAGE_TO_VIDEO"}, True, True, True, True, False, False, False),
        ("HYBRID", "ltx25.api.fast", {"IMAGE_TO_VIDEO"}, True, True, True, True, True, False, True),
        ("HYBRID", "wan22.animate.mlx.move", {"IMAGE_TO_VIDEO"}, True, True, True, True, True, False, False),
        ("LOCAL_ONLY", "ltx25.mlx.q4", {"IMAGE_TO_VIDEO"}, True, True, True, True, True, True, False),
        ("LOCAL_ONLY", "ltx25.mlx.q4", {"MOTION_TRANSFER"}, True, True, True, True, True, False, False),
    ]
    for mode, key, capabilities, allow, external, paid, budget, license_ok, production, expected in cases:
        profile = profiles[key]
        cloud = profile["executionMode"] == "CLOUD"
        policy_allows = (
            (mode != "LOCAL_ONLY" or not cloud)
            and (mode != "CLOUD_ONLY" or cloud)
            and (not cloud or (paid and (mode != "HYBRID" or (allow and external))))
            and budget and license_ok and capabilities <= set(profile["capabilities"])
            and (not production or profile["productionEnabled"])
        )
        assert policy_allows == expected, (mode, key, capabilities, expected)
    return len(cases)


def check_prices(legacy, profiles):
    rows = read_csv("model-pricing.csv")
    historical = Counter()
    public = Counter()
    for row in rows:
        price = float(row["priceUsd"]) if row["priceUsd"] else None
        key = row["key"]
        if row["evidenceStatus"] == "LEGACY_SNAPSHOT":
            model = legacy[key]
            assert (row["provider"], row["endpoint"], row["capability"]) == (
                model["provider"], model.get("endpoint", ""), model["capability"]
            ), row
            historical[key, row["unit"], price, row["option"], row["source"]] += 1
        else:
            assert row["evidenceStatus"] == "PUBLIC_REFERENCE" and price is not None and price >= 0, row
            profile = profiles[key]
            assert (row["model"], row["provider"], row["endpoint"], row["capability"], row["checkedAt"]) == (
                profile["modelId"], profile["provider"], profile["apiEndpoint"] or "",
                profile["capabilities"][0], profile["verifiedAt"]
            ), row
            public[key, row["unit"], price, row["option"], row["sourceUrls"]] += 1
    assert historical == Counter(
        (key, part["unit"], part["priceUsd"], part.get("option", ""), part.get("source", ""))
        for key, model in legacy.items() for part in model.get("prices", [])
    )
    assert public == Counter(
        (key, part["unit"], part["priceUsd"], part["option"], part["sourceUrl"])
        for key, profile in profiles.items() for part in profile["pricing"]
    )
    for key, profile in profiles.items():
        if "AUDIO_TO_VIDEO" in profile["capabilities"] and profile["executionMode"] == "CLOUD":
            assert {part["unit"] for part in profile["pricing"]} == {"input_audio_second"}, key
    return len(rows), sum(public.values())


def main():
    if not __debug__:
        raise SystemExit("Run without -O so design assertions execute.")
    schemas = {name: read(name + ".schema")
               for name in ("project", "script", "product", "execution-profile", "local-worker")}
    for schema in schemas.values():
        Draft202012Validator.check_schema(schema)
    projects = check_contracts(schemas)
    legacy, profiles, routes = check_registry(read("model-registry.example"), schemas["execution-profile"])
    examples = check_execution_examples(schemas, projects, profiles)
    nodes, presets = check_workflow(routes)
    cases = check_policy_fixtures(profiles)
    prices, public = check_prices(legacy, profiles)
    print(
        f"PASS: {len(schemas)} schemas, {len(projects)} project examples, {examples} execution/worker examples, "
        f"{nodes} DAG nodes / {presets} presets, {len(legacy)} legacy models, {len(profiles)} execution profiles, "
        f"{cases} routing fixtures, {prices} price rows ({public} rechecked public references)."
    )


if __name__ == "__main__":
    main()
