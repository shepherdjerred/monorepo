# XenForo declaration stubs

XenForo is proprietary, so its source is not in this repository and PHPStan
cannot read it. The files in `xenforo/` declare the parts of it that the forum's
PHP uses, so that PHPStan can check our side of each call.

A stub proves nothing about XenForo. Its types are our reading of how our own
code uses the class. If a stub is wrong, PHPStan agrees with the wrong stub, and
only `scripts/local-integration.ts`, which runs a licensed copy, shows it.

## Writing a stub

- Work from the forum's code and this repository only. Never open, copy or
  paraphrase XenForo's source, comments or docblocks, and never commit a XenForo
  file.
- Declare only what the forum's code uses: the class, and the methods, constants
  and properties it reaches. Remove a declaration when its last use goes.
- Leave method bodies empty.
- Use a narrow type only when our code already depends on it. Use `mixed` when
  the code does not show the type. A guess that hides a finding is worse than the
  finding.
- When a finding comes from a stub that is too vague or wrong, fix the stub
  rather than adding the finding to the baseline.
- `app.php` and `mvc.php` map short names such as `XF:User` to their entity,
  repository and service classes. Add a new short name to its map.
- `extensions.php` declares the `XFCP_` parents that XenForo creates from
  `addon/Storm/Forum/_data/class_extensions.xml`.
- `libraries.php` declares classes from open-source libraries that XenForo
  bundles. They follow the same rules.
- List a new file under `scanFiles` in `phpstan.neon`.

The Dockerfile leaves this directory out of the runtime image, and the add-on is
installed from `addon/`, so no stub is ever loaded by the forum.
