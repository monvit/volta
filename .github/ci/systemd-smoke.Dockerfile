ARG BASE_IMAGE=debian:trixie-slim
FROM ${BASE_IMAGE}

ENV container=docker
STOPSIGNAL SIGRTMIN+3

RUN printf '#!/bin/sh\nexit 101\n' > /usr/sbin/policy-rc.d \
    && chmod +x /usr/sbin/policy-rc.d \
    && apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
        dbus \
        systemd \
        systemd-sysv \
    && rm -f /usr/sbin/policy-rc.d \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

CMD ["/sbin/init"]
