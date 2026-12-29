# Private Repository Deploys

## Global GitHub Token (default)

Set one token in the admin UI. It takes effect on the next deploy, without a
restart:

```text
Config -> Global GitHub Token
```

It is stored on the host in `/srv/hosting/secrets/github-token`, readable only
by root, and is never shown again after saving.

Every site without deploy credentials of its own uses it to clone. It is only
sent to `https://github.com/...` repositories; SSH URLs and other hosts need
their own credentials. The token needs read access to the contents of all those
repositories.

A site that already has its own token or key keeps using it. To switch it over,
open `Deploy Auth` and choose `Use global token`.

## Per-Site Credentials

Each site can have its own deploy credentials configured in the admin UI:

```text
Site card -> Deploy Auth
```

Credentials are stored under the site folder on the host:

```text
/srv/hosting/sites/<slug>/deploy.env
/srv/hosting/sites/<slug>/deploy_key
```

They are not stored in Git and are not rendered back into the admin UI after saving.

## HTTPS Token

Use this for GitHub HTTPS repository URLs such as:

```text
https://github.com/owner/private-repo.git
```

For GitHub fine-grained tokens, the username can usually be:

```text
x-access-token
```

The token needs read access to the repository contents.

## SSH Deploy Key

Use this for SSH repository URLs such as:

```text
git@github.com:owner/private-repo.git
```

Paste the private key in the admin form and add the corresponding public key as a deploy key in GitHub.

## Clearing Credentials

`Clear credentials` removes the site's own credentials and also opts it out of
the global token. Use it when:

- the repo becomes public,
- the site is deployed by upload instead of Git.
