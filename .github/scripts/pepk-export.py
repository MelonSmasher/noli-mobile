#!/usr/bin/env python3
"""Exports the release key for Play App Signing with Google's pepk tool.

pepk reads the keystore and key passwords from flags, which would put them on
the command line, or from java.io.Console, which needs a terminal. This runs
pepk on a pseudo-terminal and answers its two password prompts from the
environment. Console.readPassword turns echo off before printing its prompt,
so the answers never appear in the output.

    NOLI_ANDROID_KEYSTORE_PASSWORD=… NOLI_ANDROID_KEY_PASSWORD=… \\
      pepk-export.py <pepk.jar> <keystore> <alias> <encryption-key.pem> <output.zip>

<encryption-key.pem> is the PEM public key Play Console shows under App
signing, "Export and upload a key from Java keystore"; pepk encrypts the
release key to it with RSA AES key wrap.
"""

import os
import pty
import sys

PROMPTS = (
    (b"Enter password for store '", "NOLI_ANDROID_KEYSTORE_PASSWORD"),
    (b"Enter password for key '", "NOLI_ANDROID_KEY_PASSWORD"),
)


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
    if len(argv) != 5:
        print(
            "usage: pepk-export.py <pepk.jar> <keystore> <alias> <encryption-key.pem> <output.zip>",
            file=sys.stderr,
        )
        return 2
    jar, keystore, alias, key, output = argv
    if not os.path.isfile(key):
        print(f"pepk-export.py: no encryption key at {key}", file=sys.stderr)
        return 2
    answers = {}
    for prompt, name in PROMPTS:
        value = os.environ.get(name, "")
        if not value:
            print(f"pepk-export.py: {name} is not set", file=sys.stderr)
            return 2
        answers[prompt] = value.encode() + b"\n"
    command = [
        "java",
        "-jar",
        jar,
        f"--keystore={keystore}",
        f"--alias={alias}",
        f"--output={output}",
        "--include-cert",
        "--rsa-aes-encryption",
        f"--encryption-key-path={key}",
    ]
    status = run_with_answers(command, answers)
    if status == 0 and not os.path.isfile(output):
        print(f"pepk-export.py: pepk succeeded but wrote no {output}", file=sys.stderr)
        return 1
    return status


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
