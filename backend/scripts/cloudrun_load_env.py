"""Load a PhotoPilot env file into a Cloud Run project: secrets to Secret
Manager, everything else written to a plain env-vars YAML for `gcloud run`.

    python scripts/cloudrun_load_env.py PROJECT ENV_FILE OUT_VARS_YAML

Values are piped to gcloud on stdin and never printed. Safe to re-run: an
existing secret gets a new version only when its value changed.
"""

import subprocess
import sys

SECRETS = {
    "PHOTOPILOT_DATABASE_URL",
    "PHOTOPILOT_GEMINI_API_KEY",
    "PHOTOPILOT_JWT_SIGNING_KEY",
    "PHOTOPILOT_ADMIN_API_TOKEN",
    "PHOTOPILOT_MONGODB_URI",
    "PHOTOPILOT_S3_ACCESS_KEY_ID",
    "PHOTOPILOT_S3_SECRET_ACCESS_KEY",
    "PHOTOPILOT_BREVO_API_KEY",
    "PHOTOPILOT_RESEND_API_KEY",
    "PHOTOPILOT_SUPABASE_SECRET_KEY",
    "PHOTOPILOT_SUPABASE_EMAIL_HOOK_SECRET",
    "PHOTOPILOT_REVENUECAT_SERVER_API_KEY",
    "PHOTOPILOT_ATTEST_PLAY_DECRYPTION_KEY",
    "PHOTOPILOT_ATTEST_PLAY_VERIFICATION_KEY",
}
# Railway-only helper, referenced by the database URL there. Not a setting.
SKIP = {"SUPABASE_DB_PASSWORD"}


def parse(path: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for raw in open(path, encoding="utf-8"):
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key, value = key.strip(), value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        out[key] = value
    return out


def gcloud(*args: str, stdin: str | None = None) -> subprocess.CompletedProcess:
    return subprocess.run(["gcloud", *args], input=stdin, text=True, capture_output=True)


def main() -> int:
    project, env_file, vars_out = sys.argv[1:4]
    env = parse(env_file)
    plain: dict[str, str] = {}
    for key, value in env.items():
        if key in SKIP:
            continue
        if key not in SECRETS:
            plain[key] = value
            continue
        name = key.lower().replace("_", "-")
        exists = gcloud("secrets", "describe", name, "--project", project)
        if exists.returncode != 0:
            made = gcloud(
                "secrets",
                "create",
                name,
                "--project",
                project,
                "--replication-policy=automatic",
            )
            if made.returncode != 0:
                print(f"create {name}: {made.stderr.strip()}", file=sys.stderr)
                return 1
        else:
            current = gcloud(
                "secrets",
                "versions",
                "access",
                "latest",
                "--secret",
                name,
                "--project",
                project,
            )
            if current.returncode == 0 and current.stdout == value:
                print(f"secret {name}: unchanged")
                continue
        added = gcloud(
            "secrets",
            "versions",
            "add",
            name,
            "--project",
            project,
            "--data-file=-",
            stdin=value,
        )
        if added.returncode != 0:
            print(f"add {name}: {added.stderr.strip()}", file=sys.stderr)
            return 1
        print(f"secret {name}: stored")
    missing = SECRETS - env.keys()
    if missing:
        print("not in env file (skipped):", ", ".join(sorted(missing)))
    with open(vars_out, "w", encoding="utf-8") as fh:
        for key, value in sorted(plain.items()):
            fh.write(f'{key}: "{value}"\n')
    print(f"plain variables written: {len(plain)} -> {vars_out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
