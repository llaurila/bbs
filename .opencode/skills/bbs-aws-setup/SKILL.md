---
name: bbs-aws-setup
description: Guide a SysOp through AWS sign-in, dedicated private S3 storage provisioning, least-privilege runtime access and compatibility checks for this BBS.
---

## Establish the target

Read docs/AWS.md. Use supplied details first. Ask together for missing account
readiness, location or region, hosting environment and whether this is a new
installation. For Finland suggest Stockholm (eu-north-1). For an existing
installation stop before creating resources or initialising. For an interrupted
setup recover using the original account, region and stack with --resume.

Check Node 24 or 26, pinned pnpm, installed dependencies and AWS CLI v2. Offer the
official links in the guide if needed. Let the operator complete browser login
in their own terminal. Never request keys, tokens, browser codes or credentials,
read credential files, dump the environment or put secrets in chat or logs.
Use a clean shell without emulator overrides. Keep the provisioning identity
separate from the application.

## Provision

Use pnpm setup:aws --region <region> with optional --stack, --days and
--role as documented. Use only a confirmed existing dedicated role name.
Explain account, region, retention, role attachment, S3 charges and the retained
bucket before approval. Obtain explicit authorisation for AWS changes. Use
the interactive preview, leave the decision to the operator if you cannot
interact securely. Never pipe yes, update an existing stack, delete or retry
a failed creation blindly. Record the completion time and configuration path.

## Hand over

Follow the hosting-specific steps in docs/AWS.md to grant the generated policy.
Do not create long-lived keys or use provisioning credentials to run the BBS.
Offer bbs-theme during the 15 minute versioning propagation window. Check
the runtime identity and target in the intended environment. Explain disposable
writes, charges and retained versions. Only with explicit approval after the
wait, run pnpm verify:aws with the matching --stack. On failure report the
failed step and any cleanup uncertainty. Do not run the live integration suite.
Report actual checks, pending actions and the exact init command with the
chosen template and environment file. Initialisation needs separate approval.
