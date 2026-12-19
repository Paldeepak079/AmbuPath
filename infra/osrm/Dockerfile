FROM python:3.12-slim
RUN apt-get update && apt-get install -y --no-install-recommends libexpat1 libbz2-1.0 && pip install --no-cache-dir osmium==4.4.0
WORKDIR /work
ENTRYPOINT ["python","infra/osrm/prepare.py"]
