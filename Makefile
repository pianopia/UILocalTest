SHELL := /bin/bash
.DEFAULT_GOAL := up

ENV ?=
ARGS ?=
PORT ?= 3100
NODE ?= node
NPX ?= npx
OLLAMA_MODEL ?= qwen3.5:9b
OLLAMA_BASE_URL ?= http://127.0.0.1:11434

.PHONY: install ensure-chromium ensure-ollama-server ensure-ollama-model test test-headed test-agent report settings settings-open up up-open clean

install:
	npm install
	$(NPX) playwright install

ensure-chromium:
	@$(NODE) -e 'const fs=require("fs"); const p=require("@playwright/test").chromium.executablePath(); if (fs.existsSync(p)) { console.log("Chromium is installed:", p); process.exit(0);} console.log("Chromium is not installed."); process.exit(1);' \
	|| (echo "Installing Chromium for Playwright..."; $(NPX) playwright install chromium)

ensure-ollama-server:
	@command -v ollama >/dev/null 2>&1 || (echo "ollama command not found. Install Ollama first."; exit 1)
	@curl -fsS "$(OLLAMA_BASE_URL)/api/tags" >/dev/null 2>&1 \
	&& echo "Ollama server is running: $(OLLAMA_BASE_URL)" \
	|| (echo "Starting Ollama server..."; \
		nohup ollama serve >/tmp/ollama-serve.log 2>&1 & \
		for i in $$(seq 1 30); do \
			sleep 1; \
			if curl -fsS "$(OLLAMA_BASE_URL)/api/tags" >/dev/null 2>&1; then \
				echo "Ollama server started: $(OLLAMA_BASE_URL)"; \
				exit 0; \
			fi; \
		done; \
		echo "Failed to start Ollama server. Check /tmp/ollama-serve.log"; \
		exit 1)

ensure-ollama-model: ensure-ollama-server
	@MODEL_EXISTS=$$(curl -sS "$(OLLAMA_BASE_URL)/api/tags" | grep -Eq "\"name\"[[:space:]]*:[[:space:]]*\"$(OLLAMA_MODEL)\"" && echo yes || echo no); \
	if [ "$$MODEL_EXISTS" = "yes" ]; then \
		echo "Ollama model is installed: $(OLLAMA_MODEL)"; \
	else \
		echo "Pulling Ollama model via API: $(OLLAMA_MODEL)"; \
		PULL_RES=$$(curl -sS -X POST "$(OLLAMA_BASE_URL)/api/pull" \
			-H "Content-Type: application/json" \
			-d "{\"name\":\"$(OLLAMA_MODEL)\",\"stream\":false}"); \
		if echo "$$PULL_RES" | grep -q "\"error\""; then \
			echo "Failed to pull model $(OLLAMA_MODEL)."; \
			echo "$$PULL_RES"; \
			exit 1; \
		fi; \
		echo "Ollama model pull completed: $(OLLAMA_MODEL)"; \
	fi

test: ensure-chromium ensure-ollama-model
	$(NODE) src/run-tests.js $(if $(ENV),--env $(ENV),) $(ARGS)

test-headed: ensure-chromium ensure-ollama-model
	HEADLESS=false $(NODE) src/run-tests.js $(if $(ENV),--env $(ENV),) $(ARGS)

test-agent: ensure-chromium ensure-ollama-model
	$(NODE) src/run-agent-loop.js $(if $(ENV),--env $(ENV),) $(ARGS)

report:
	$(NPX) playwright show-report artifacts/report/html

settings:
	PORT=$(PORT) $(NODE) src/server.js

settings-open:
	PORT=$(PORT) $(NODE) src/server.js & \
	SERVER_PID=$$!; \
	sleep 1; \
	if command -v open >/dev/null 2>&1; then \
		open "http://localhost:$(PORT)"; \
	elif command -v xdg-open >/dev/null 2>&1; then \
		xdg-open "http://localhost:$(PORT)"; \
	else \
		echo "Browser opener not found. Open http://localhost:$(PORT) manually."; \
	fi; \
	wait $$SERVER_PID

up: ensure-chromium ensure-ollama-model settings

up-open: ensure-chromium ensure-ollama-model settings-open

clean:
	rm -rf artifacts playwright-report test-results
