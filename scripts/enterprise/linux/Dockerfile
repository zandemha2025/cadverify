# Test dependencies only. The runner supplies a tracked copy of the application.
FROM python:3.12-slim-trixie@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016 AS geometry
RUN apt-get update -o Acquire::Retries=3 && apt-get install -y --no-install-recommends \
   ca-certificates build-essential cmake ninja-build libocct-data-exchange-dev libocct-draw-dev libtbb-dev \
   libgl1-mesa-dev libglu1-mesa-dev zlib1g-dev libeigen3-dev liblapack-dev libblas-dev && \
   rm -rf /var/lib/apt/lists/*
WORKDIR /build
COPY gmsh-4.15.2-source.tgz* ./
RUN sha256sum -c gmsh-4.15.2-source.tgz.sha256 && tar xzf gmsh-4.15.2-source.tgz && mkdir -p /out && cp gmsh-4.15.2-source/api/gmsh.py /out/
RUN cmake -S gmsh-4.15.2-source -B compiled -G Ninja \
    -DCMAKE_BUILD_TYPE=Release -DENABLE_BUILD_SHARED=ON -DENABLE_FLTK=OFF -DENABLE_OPENMP=ON \
    -DENABLE_OCC=ON -DENABLE_OCC_CAF=ON -DENABLE_BUILD_LIB=OFF && \
    grep -q '#define HAVE_OCC' compiled/src/common/GmshConfig.h
RUN cmake --build compiled --target shared --parallel 3 && cp -L compiled/libgmsh.so.4.15 /out/ && \
    cd /out && python -c "import gmsh;gmsh.initialize();print(gmsh.__version__,gmsh.model.occ.addBox(0,0,0,1,1,1));gmsh.finalize()"

FROM python:3.12-slim-trixie@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016 AS deps
RUN apt-get update -o Acquire::Retries=3 && apt-get install -y --no-install-recommends \
   build-essential libgl1 libglu1-mesa libxcursor1 libxfixes3 libxft2 libxinerama1 libgomp1 \
   libglib2.0-0 libpango-1.0-0 libpangocairo-1.0-0 libcairo2 libgdk-pixbuf-2.0-0 \
   libffi-dev xmlsec1 libxmlsec1-dev pkg-config libxrender1 libxext6 libsm6 libice6 \
   curl poppler-utils git ca-certificates && rm -rf /var/lib/apt/lists/*
COPY native.lock requirements-test.txt /qa/
RUN --mount=type=cache,id=sc-qa-python-arm,target=/root/.cache/pip python -m pip install --require-hashes -r /qa/native.lock
RUN --mount=type=cache,id=sc-qa-python-arm,target=/root/.cache/pip python -m pip install -r /qa/requirements-test.txt && pip check

FROM postgres:16@sha256:ca0bd484cb98bf4b24eb1010e73fb3fcbd6714d240fbc1a10eea5b7dbecb641d AS pg
FROM deps
RUN apt-get update -o Acquire::Retries=3 && apt-get install -y --no-install-recommends libocct-data-exchange-dev libtbb-dev liblapack3 libblas3 libgomp1 libpq5 libxxhash0 && rm -rf /var/lib/apt/lists/*
COPY --from=pg /usr/lib/postgresql/16/bin/pg_dump /usr/lib/postgresql/16/bin/pg_restore /usr/lib/postgresql/16/bin/psql /usr/local/bin/
RUN pg_dump --version | grep 'PostgreSQL) 16\.' && pg_restore --version && psql --version
COPY --from=geometry /out/ /usr/local/lib/python3.12/site-packages/
RUN python -c 'import gmsh; gmsh.initialize(); assert gmsh.__version__=="4.15.2" and gmsh.model.occ.addBox(0,0,0,1,1,1)>0;gmsh.finalize();import OCP; import xmlsec' && python -m pip check
# Supply the identical Gmsh example used by the pinned wheel in CI.
COPY --from=geometry /build/gmsh-4.15.2-source/examples/api/as1-tu-203.stp /usr/local/share/doc/gmsh/examples/api/
RUN echo 'd40db2ed6f741d2955329f9751c7e3e0a14cbfeb4e11d8338cf110765b9042f9  /usr/local/share/doc/gmsh/examples/api/as1-tu-203.stp' | sha256sum -c -
RUN chmod 0444 /qa/native.lock /qa/requirements-test.txt && useradd -u 10001 -m cadverify
USER cadverify
WORKDIR /proof/backend
ENV PYTHONPATH=/proof/backend OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 MKL_NUM_THREADS=1
