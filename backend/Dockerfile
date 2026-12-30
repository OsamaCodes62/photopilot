# PhotoPilot API — production image.
#
# Build from the `backend/` directory so that `.dockerignore` beside this file
# applies:
#
#   docker build -t photopilot-api:$(git rev-parse --short HEAD) backend/
#
# Two omissions are the point of the file rather than an oversight:
#
#   * `testing/` is not copied. `app/providers/registry.py` imports the mock
#     provider inside a function body precisely so an image built without that
#     directory still starts, which makes "production served a Pillow-filtered
#     fake edit and charged for it" unreachable by import, on top of the two
#     runtime guards in `Settings` and `get_provider`.
#   * No `.env` is copied, ever. `app/config.py` sets `env_file=".env"`, so a
#     baked file would silently outrank the environment the orchestrator
#     injects — and would be a credential frozen into a layer that `docker
#     history` hands to anyone who can pull the image.
#
# Python 3.13 to match `backend/.python-version` and `[tool.mypy] python_version`
# (`requires-python` floors at 3.12, but 3.13 is what is tested).

# ----------------------------------------------------------------- build stage
FROM python:3.13-slim-bookworm AS build

# uv pinned to the version that produced `uv.lock`. `--frozen` below then turns
# a lockfile that has drifted from pyproject.toml into a build failure instead
# of a silent re-resolution that ships something nobody tested.
COPY --from=ghcr.io/astral-sh/uv:0.12.10 /uv /usr/local/bin/uv

ENV UV_PYTHON=python3.13 \
    UV_PYTHON_DOWNLOADS=never \
    UV_LINK_MODE=copy \
    UV_COMPILE_BYTECODE=1

WORKDIR /srv/photopilot

# Dependencies first, from only the three files that describe them, so editing
# a source file re-uses this layer instead of reinstalling the whole tree.
# README.md is here because `[project] readme` names it and the wheel build
# would otherwise fail. Every current dependency has a manylinux wheel, which
# is why no compiler is installed; if one stops being true, add
# `build-essential` *in this stage only* — that split is what the runtime stage
# below is for.
COPY pyproject.toml uv.lock README.md ./
RUN uv sync --frozen --no-dev --no-install-project --no-editable

# `--no-dev` is repeated because each `uv sync` resolves the environment from
# scratch; omitting it here would reinstall pytest, mypy and ruff.
COPY app ./app
RUN uv sync --frozen --no-dev --no-editable
# Bake the small u2netp weights into the same production image. This prevents
# the first customer request from downloading a model at runtime.
RUN U2NET_HOME=/srv/rembg-models .venv/bin/python -c "from rembg import new_session; new_session('u2netp')"

# --------------------------------------------------------------- runtime stage
FROM python:3.13-slim-bookworm AS runtime

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH="/srv/photopilot/.venv/bin:$PATH" \
    PORT=8000 \
    U2NET_HOME=/srv/rembg-models

# System account, no password, no shell login expected. Numeric uid is fixed so
# a mounted volume's ownership does not depend on Debian's next free uid.
RUN useradd --system --uid 10001 --create-home --home-dir /home/photopilot photopilot

WORKDIR /srv/photopilot

# Copied to the identical path it was built at: a virtualenv's `pyvenv.cfg` and
# console scripts hold absolute paths, so a relocated venv is a broken one.
# Left owned by root — the service must not be able to rewrite its own code.
COPY --from=build --chown=root:root /srv/photopilot/.venv ./.venv
COPY --from=build --chown=photopilot:photopilot /srv/rembg-models /srv/rembg-models

# `--no-editable` installed `app` into the venv as a real wheel, so there is
# exactly one copy of the service's code in the image and no loose source tree
# for anything to import by accident. What is copied here is what Alembic needs
# and nothing more: the release step runs `alembic upgrade head` from this same
# image (see /DEPLOYMENT.md), and alembic.ini's `script_location = migrations`
# plus `prepend_sys_path = .` resolve against this working directory.
COPY --chown=root:root alembic.ini ./alembic.ini
COPY --chown=root:root migrations ./migrations

USER photopilot
EXPOSE 8000

# Liveness, and deliberately `/health` rather than `/health/ready`:
# `/health/ready` reports on the database and the object store, so attaching it
# to a restart policy converts a ten-second Postgres blip into a restart loop
# (app/routers/health.py makes the same distinction). urllib rather than curl —
# the slim image ships no curl, and adding one just to probe a local port is a
# CVE feed to follow forever.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python -c "import os,urllib.request as u; u.urlopen('http://127.0.0.1:'+os.environ.get('PORT','8000')+'/health', timeout=4).read()"

# One uvicorn worker per container, on purpose. The rate limiter is an
# in-process token bucket (app/security/limits.py is explicit that N workers
# serve N times the advertised per-device limit), so horizontal scale belongs
# behind the load balancer, not inside the container — until that limiter moves
# to Redis. Shell form so the `$PORT` most platforms inject is expanded at
# start; `exec` so uvicorn is pid 1 and receives SIGTERM directly, which is what
# lets the lifespan shutdown in app/main.py actually run on a rolling deploy.
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port \"${PORT:-8000}\" --workers 1"]
