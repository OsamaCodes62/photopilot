"""Maintenance commands that run outside a request.

    uv run python -m app.cli gc
    uv run python -m app.cli make-test-account tester@example.com [--pro] [--email-link]
    uv run python -m app.cli comp-pro <supabase-user-id> --reason "..." [--confirm-production]
    uv run python -m app.cli sandbox-tester <user-id> --reason "..." [--confirm-production]

`make-test-account` (testing only) and `comp-pro` (e.g. a store reviewer's
account, production included) are `app/services/test_accounts.py`, and so is
`sandbox-tester`, which makes one account's store test purchases count in
production as if they were real.

`gc` is the retention sweep in `app/services/gc.py`, which has to be scheduled
by whatever runs the deployment (a platform cron, a Kubernetes CronJob, a
scheduled task) because this service deliberately owns no scheduler of its
own — see `DEPLOYMENT.md`. A background thread inside the API process would run
N times on N instances and would stop running whenever the last instance was
busy or restarting, which is the property you least want from the thing that
controls storage growth.

Built on the same `Settings` and the same store/engine construction the app
uses (`app/deps.py`), so a sweep cannot be pointed at a different bucket or a
different database than the service it is cleaning up after — including the
boot-time refusal to run production-like against a mock provider or SQLite.
"""

from __future__ import annotations

import argparse
import asyncio
import sys
from collections.abc import Sequence
from pathlib import Path

from sqlalchemy.exc import SQLAlchemyError

from app.config import get_settings
from app.db.base import create_engine, create_session_factory
from app.deps import build_object_store
from app.logging import configure_logging, get_logger
from app.services import gc, test_accounts


async def _run_gc() -> int:
    settings = get_settings()
    configure_logging(settings)
    log = get_logger("photopilot.cli")

    engine = create_engine(settings.database_url)
    session_factory = create_session_factory(engine)
    store = build_object_store(settings)

    log.info("gc.started", env=settings.env)
    try:
        async with session_factory() as session:
            result = await gc.run_all(session, store, settings)
            await session.commit()
    except SQLAlchemyError:
        # Overwhelmingly this is "the database has no tables yet" — a sweep
        # pointed at a database the release step never migrated. Said in one
        # line, because the alternative is a scheduler emailing a SQLAlchemy
        # traceback at 03:00 whose actual meaning is one missing command.
        log.exception(
            "gc.database_error",
            database_url_scheme=settings.database_url.split("://", 1)[0],
            hint="run `alembic upgrade head` against this database first",
        )
        return 2
    finally:
        await engine.dispose()

    log.info(
        "gc.finished",
        uploads_purged=result.uploads_purged,
        version_objects_purged=result.version_objects_purged,
        challenges_deleted=result.challenges_deleted,
        objects_deleted=result.objects_deleted,
        objects_failed=result.objects_failed,
    )
    # A non-zero exit on object-delete failures, so a scheduler surfaces a
    # bucket that has started refusing deletes instead of reporting success
    # every night while the backlog grows. The database work committed either
    # way — the sweep is idempotent and the next run retries the same objects.
    return 1 if result.objects_failed else 0


def _save_credentials(path: str, account: test_accounts.TestAccount, env: str) -> None:
    """Record the account in a git-ignored env file (e.g. mobile/.env.auth.local),
    replacing any earlier entry for the same kind, so the password never has
    to be copied out of a terminal by hand."""
    prefix = f"{env.upper()}_{'PRO' if account.pro else 'FREE'}_TEST_ACCOUNT"
    values = {
        f"{prefix}_EMAIL": account.email,
        f"{prefix}_PASSWORD": account.password or "(emailed link, no password)",
        f"{prefix}_USER_ID": account.user_id,
    }
    target = Path(path)
    lines = target.read_text().splitlines() if target.exists() else []
    kept = [line for line in lines if line.split("=", 1)[0] not in values]
    header = (
        f"# {'Pro' if account.pro else 'Free'} test account ({env}) - app.cli make-test-account"
    )
    kept = [line for line in kept if line != header]
    # Removing an earlier entry leaves its blank separator behind; collapse
    # runs of blank lines so repeated runs do not grow the file.
    kept = [line for i, line in enumerate(kept) if line.strip() or (i and kept[i - 1].strip())]
    while kept and not kept[-1].strip():
        kept.pop()
    kept += ["", header, *(f"{key}={value}" for key, value in values.items())]
    target.write_text("\n".join(kept).lstrip("\n") + "\n")


async def _make_test_account(
    email: str, *, pro: bool, email_link: bool, save_to: str | None
) -> int:
    settings = get_settings()
    configure_logging(settings)
    engine = create_engine(settings.database_url)
    session_factory = create_session_factory(engine)
    try:
        async with session_factory() as session:
            account = await test_accounts.create_test_account(
                session, settings, email=email, pro=pro, email_link=email_link
            )
            await session.commit()
    except test_accounts.TestAccountError as exc:
        print(f"make-test-account: {exc}", file=sys.stderr)
        return 1
    finally:
        await engine.dispose()

    # stdout, not the structured log: the password is shown once, to the
    # operator who ran this, and must never land in log storage.
    print(f"Created {'Pro' if account.pro else 'free'} test account in {settings.env}")
    print(f"  email:    {account.email}")
    if account.password is not None:
        print(f"  password: {account.password}")
    else:
        print("  sign-in:  emailed link (open it on the test phone)")
    print(f"  user id:  {account.user_id}")
    if save_to:
        _save_credentials(save_to, account, settings.env)
        print(f"  saved to: {save_to}")
    return 0


async def _comp_pro(
    supabase_user_id: str, *, email: str | None, days: int, reason: str, confirm: bool
) -> int:
    settings = get_settings()
    configure_logging(settings)
    engine = create_engine(settings.database_url)
    session_factory = create_session_factory(engine)
    try:
        async with session_factory() as session:
            user_id, expires = await test_accounts.comp_pro_account(
                session,
                settings,
                supabase_user_id=supabase_user_id,
                email=email,
                days=days,
                reason=reason,
                confirm_production=confirm,
            )
            await session.commit()
    except test_accounts.TestAccountError as exc:
        print(f"comp-pro: {exc}", file=sys.stderr)
        return 1
    finally:
        await engine.dispose()
    print(f"Comped Pro in {settings.env} until {expires:%Y-%m-%d} (user id {user_id})")
    return 0


async def _sandbox_tester(user_id: str, *, reason: str, confirm: bool) -> int:
    settings = get_settings()
    configure_logging(settings)
    engine = create_engine(settings.database_url)
    session_factory = create_session_factory(engine)
    try:
        async with session_factory() as session:
            await test_accounts.make_sandbox_tester(
                session, settings, user_id=user_id, reason=reason, confirm_production=confirm
            )
            await session.commit()
    except test_accounts.TestAccountError as exc:
        print(f"sandbox-tester: {exc}", file=sys.stderr)
        return 1
    finally:
        await engine.dispose()
    print(f"Test purchases now count as real for {user_id} in {settings.env}")
    return 0


def _write_supabase_templates(out_dir: str) -> int:
    from app.services import auth_email

    target = Path(out_dir)
    target.mkdir(parents=True, exist_ok=True)
    index = ["# Supabase email templates", ""]
    for action, (subject, html) in auth_email.supabase_templates().items():
        (target / f"{action}.html").write_text(html + "\n")
        name = auth_email.SUPABASE_TEMPLATE_NAMES[action]
        index.append(f"- **{name}**: subject `{subject}`, body `{action}.html`")
    (target / "README.md").write_text("\n".join(index) + "\n")
    print(f"Wrote {len(index) - 2} templates to {target}")
    return 0


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="app.cli", description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("gc", help="run the retention sweep (06 §8.4)")
    make = sub.add_parser(
        "make-test-account",
        help="create a signed-in free or Pro account for testers (testing env only)",
    )
    make.add_argument("email")
    make.add_argument(
        "--pro", action="store_true", help="comp an active Pro subscription (no store purchase)"
    )
    make.add_argument(
        "--email-link",
        action="store_true",
        help="email a sign-in link instead of printing a password (needs an email sender)",
    )
    make.add_argument(
        "--save-to",
        metavar="ENV_FILE",
        help="also write the credentials into this git-ignored env file, "
        "e.g. ../mobile/.env.auth.local",
    )

    templates = sub.add_parser(
        "supabase-email-templates",
        help="write the branded auth emails as Supabase dashboard templates",
    )
    templates.add_argument("out_dir")

    comp = sub.add_parser(
        "comp-pro", help="give an existing login free Pro, e.g. a store reviewer's"
    )
    comp.add_argument("supabase_user_id", help="the Auth user's id (Supabase → Users)")
    comp.add_argument("--email", help="recorded on the account if it is created here")
    comp.add_argument("--reason", required=True, help='shown to operators, e.g. "Play review"')
    comp.add_argument("--days", type=int, default=test_accounts.COMP_PRO_DAYS)
    comp.add_argument(
        "--confirm-production",
        action="store_true",
        help="required in staging/production: this is free Pro on a real account",
    )

    sandbox = sub.add_parser(
        "sandbox-tester",
        help="count one account's store test purchases as real (QA on production builds)",
    )
    sandbox.add_argument("user_id", help="the PhotoPilot user id (the account has signed in)")
    sandbox.add_argument("--reason", required=True, help='shown to operators, e.g. "owner QA"')
    sandbox.add_argument(
        "--confirm-production",
        action="store_true",
        help="required in staging/production: test-card purchases will grant real Pro",
    )

    args = parser.parse_args(argv)
    # `required=True` on the subparsers means argparse has already exited 2 for
    # anything that is not a registered command.
    if args.command == "supabase-email-templates":
        return _write_supabase_templates(args.out_dir)
    if args.command == "sandbox-tester":
        return asyncio.run(
            _sandbox_tester(args.user_id, reason=args.reason, confirm=args.confirm_production)
        )
    if args.command == "comp-pro":
        return asyncio.run(
            _comp_pro(
                args.supabase_user_id,
                email=args.email,
                days=args.days,
                reason=args.reason,
                confirm=args.confirm_production,
            )
        )
    if args.command == "make-test-account":
        return asyncio.run(
            _make_test_account(
                args.email, pro=args.pro, email_link=args.email_link, save_to=args.save_to
            )
        )
    return asyncio.run(_run_gc())


if __name__ == "__main__":
    sys.exit(main())
