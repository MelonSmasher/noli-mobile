#!/usr/bin/env python3
"""Exports the release key for Play App Signing with Google's pepk tool.

pepk reads the keystore and key passwords from flags, which would put them on
the command line, or from java.io.Console, which needs a terminal. This runs
pepk on a pseudo-terminal and answers its two password prompts from the
environment. Console.readPassword turns echo off before printing its prompt,
so the answers never appear in the output.

    NOLI_ANDROID_KEYSTORE_PASSWORD=… NOLI_ANDROID_KEY_PASSWORD=… \\
    PLAY_ENCRYPTION_PUBLIC_KEY=… \\
      pepk-export.py <pepk.jar> <keystore> <alias> <output.zip>

PLAY_ENCRYPTION_PUBLIC_KEY is the key Play Console shows under App signing,
"Export and upload a key from Java keystore": either the PEM public key
(encryption_public_key.pem, with or without its BEGIN/END lines and line
breaks, as a one-line workflow input flattens it), encrypted with RSA AES key
wrap, or the older hex key (a 4-byte identity and a 64-byte P-256 point).
"""

import base64
import binascii
import os
import pty
import re
import sys
import tempfile
import textwrap

PROMPTS = (
    (b"Enter password for store '", "NOLI_ANDROID_KEYSTORE_PASSWORD"),
    (b"Enter password for key '", "NOLI_ANDROID_KEY_PASSWORD"),
)
HEX_KEY = re.compile(r"[0-9A-Fa-f]{136}")
PEM_MARKERS = re.compile(r"-----(BEGIN|END) PUBLIC KEY-----")


def encryption_flags(value: str, workdir: str) -> list[str]:
    """pepk's encryption flags for the key Play Console shows."""
    value = value.strip()
    if HEX_KEY.fullmatch(value):
        return [f"--encryptionkey={value}"]
    body = re.sub(r"\s+", "", PEM_MARKERS.sub("", value))
    try:
        der = base64.b64decode(body, validate=True)
    except binascii.Error:
        der = b""
    # A DER SubjectPublicKeyInfo is an ASN.1 SEQUENCE; pepk checks the rest.
    if not der.startswith(b"\x30"):
        raise ValueError(
            "PLAY_ENCRYPTION_PUBLIC_KEY is neither a PEM public key nor a 136-digit hex key."
        )
    path = os.path.join(workdir, "encryption_public_key.pem")
    lines = "\n".join(textwrap.wrap(base64.b64encode(der).decode(), 64))
    with open(path, "w", encoding="ascii") as pem:
        pem.write(f"-----BEGIN PUBLIC KEY-----\n{lines}\n-----END PUBLIC KEY-----\n")
    return ["--rsa-aes-encryption", f"--encryption-key-path={path}"]


def run_with_answers(command: list[str], answers: dict[bytes, bytes]) -> int:
    """Runs command on a pseudo-terminal, answering each prompt exactly once."""
    pid, fd = pty.fork()
    if pid == 0:
        try:
            os.execvp(command[0], command)
        finally:
            os._exit(127)
    pending = dict(answers)
    seen = b""
    failure = None
    while True:
        try:
            chunk = os.read(fd, 4096)
        except OSError:  # EIO: the child closed the terminal.
            break
        if not chunk:
            break
        sys.stdout.buffer.write(chunk)
        sys.stdout.buffer.flush()
        seen += chunk
        for prompt in list(answers):
            if prompt not in seen:
                continue
            seen = seen[seen.index(prompt) + len(prompt) :]
            if prompt not in pending:
                # A second prompt means the first answer was refused; pepk
                # would wait for input forever.
                failure = f"pepk asked for {prompt.decode().strip()} again"
                os.kill(pid, 9)
                break
            os.write(fd, pending.pop(prompt))
    os.close(fd)
    _, status = os.waitpid(pid, 0)
    if failure:
        print(f"\npepk-export.py: {failure}", file=sys.stderr)
        return 1
    return os.waitstatus_to_exitcode(status)


def main(argv: list[str]) -> int:
    if len(argv) != 4:
        print("usage: pepk-export.py <pepk.jar> <keystore> <alias> <output.zip>", file=sys.stderr)
        return 2
    jar, keystore, alias, output = argv
    answers = {}
    for prompt, name in PROMPTS:
        value = os.environ.get(name, "")
        if not value:
            print(f"pepk-export.py: {name} is not set", file=sys.stderr)
            return 2
        answers[prompt] = value.encode() + b"\n"
    with tempfile.TemporaryDirectory() as workdir:
        try:
            flags = encryption_flags(os.environ.get("PLAY_ENCRYPTION_PUBLIC_KEY", ""), workdir)
        except ValueError as error:
            print(f"pepk-export.py: {error}", file=sys.stderr)
            return 2
        command = [
            "java",
            "-jar",
            jar,
            f"--keystore={keystore}",
            f"--alias={alias}",
            f"--output={output}",
            "--include-cert",
            *flags,
        ]
        status = run_with_answers(command, answers)
    if status == 0 and not os.path.isfile(output):
        print(f"pepk-export.py: pepk succeeded but wrote no {output}", file=sys.stderr)
        return 1
    return status


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
