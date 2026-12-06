hooks:
	chmod +x scripts/hooks/pre-commit
	cd scripts/hooks && ln -sfr ./pre-commit ../../.git/hooks/pre-commit

.PHONY: docker-up docker-down docker-build docker-logs \
        docker-server docker-agent docker-build-server docker-build-agent

docker-build:
	DOCKER_BUILDKIT=1 docker compose build

docker-up:
	DOCKER_BUILDKIT=1 docker compose up

docker-down:
	DOCKER_BUILDKIT=1 docker compose down

docker-logs:
	docker compose logs -f

docker-build-server:
	DOCKER_BUILDKIT=1 docker compose build server

docker-build-agent:
	DOCKER_BUILDKIT=1 docker compose build agent

docker-server:
	DOCKER_BUILDKIT=1 docker compose up --build server

docker-agent:
	DOCKER_BUILDKIT=1 docker compose up --build agent
