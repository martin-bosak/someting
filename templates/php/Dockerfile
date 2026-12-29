# Managed by someting: replaced from templates/php/Dockerfile on every deploy
# and recreate. Delete these two lines to keep local edits to this file.
FROM php:8.3-apache
RUN apt-get update \
  && apt-get install -y --no-install-recommends libpq-dev \
  && docker-php-ext-install pdo_pgsql pgsql \
  && rm -rf /var/lib/apt/lists/* \
  && sed -ri 's/Listen 80/Listen 8080/' /etc/apache2/ports.conf \
  && sed -ri 's/:80/:8080/g' /etc/apache2/sites-available/*.conf \
  && a2enmod rewrite headers \
  && cp "$PHP_INI_DIR/php.ini-production" "$PHP_INI_DIR/php.ini" \
  && printf 'expose_php = Off\n' > "$PHP_INI_DIR/conf.d/zz-hardening.ini" \
  && printf 'ServerTokens Prod\nServerSignature Off\nTraceEnable Off\n' > /etc/apache2/conf-enabled/zz-hardening.conf
WORKDIR /var/www/html
COPY . .
# Apache and PHP run entirely as www-data (port 8080 needs no root; the php
# image makes Apache's run/lock dirs writable for this). The web root is
# root-owned and read-only (the base image leaves it world-writable), so code
# cannot drop new .php files into it; writable data belongs in /data, which
# the platform hands to www-data.
RUN chown root:root /var/www/html && chmod 755 /var/www/html
USER www-data
EXPOSE 8080
