# Managed by someting: replaced from templates/python/Dockerfile on every deploy
# and recreate. Delete these two lines to keep local edits to this file.
FROM python:3.12-slim
WORKDIR /app
ENV PYTHONUNBUFFERED=1
COPY requirements*.txt ./
RUN if [ -f requirements.txt ]; then pip install --no-cache-dir -r requirements.txt; fi
COPY . .
ARG BUILD_COMMAND=""
RUN if [ -n "$BUILD_COMMAND" ]; then sh -lc "$BUILD_COMMAND"; fi
# Run as an unprivileged user (uid 1000). Installed packages stay root-owned;
# the app directory belongs to it so Python can write __pycache__ next to the
# code. The platform hands /data to uid 1000.
RUN useradd --uid 1000 --create-home --shell /usr/sbin/nologin app && chown -R app:app /app
USER app
ENV START_COMMAND="python -m gunicorn app:app --bind 0.0.0.0:8080"
EXPOSE 8080
CMD ["sh", "-lc", "$START_COMMAND"]
