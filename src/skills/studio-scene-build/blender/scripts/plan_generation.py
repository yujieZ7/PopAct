"""Match ready images to enabled PopAct image-generation profiles, without submitting tasks."""
import argparse
import json
from pathlib import Path


def asset_routes():
    path = Path(__file__).resolve().parents[1] / "references" / "asset-routes.json"
    return json.loads(path.read_text(encoding="utf-8"))


def plan_generation(ready, apis, profile_id=None, model=None):
    if profile_id is None and model is None:
        # The configured default can be filtered out when its credentials are missing.
        profile = next((api for api in apis if api.get("default")), None)
    else:
        profile = next((api for api in apis
                        if (profile_id is None or api.get("profileId") == profile_id)
                        and (model is None or api.get("model") == model)), None)
    if profile and ("image" not in profile["modes"] or not profile.get("model") or
                    not profile.get("provider") or
                    (not profile.get("profileId") and profile["provider"] != "luxreal")):
        profile = None
    plan = []
    for asset in ready:
        if profile is None:
            plan.append({**asset, "route": "ask" if apis or profile_id or model else "local"})
        else:
            target = {key: profile[key] for key in ("profileId", "provider", "model") if profile.get(key)}
            plan.append({**asset, "route": "studio", "target": target})
    return plan


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("ready", type=Path)
    parser.add_argument("apis", type=Path)
    parser.add_argument("--profile-id", help="Use only this PopAct configuration")
    parser.add_argument("--model", help="Use only this configured model")
    args = parser.parse_args()
    ready, apis = (json.loads(path.read_text(encoding="utf-8-sig"))
                   for path in (args.ready, args.apis))
    print(json.dumps(plan_generation(ready, apis, args.profile_id, args.model), ensure_ascii=False, indent=2))
