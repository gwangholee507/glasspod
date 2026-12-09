# Java 데모 앱 이미지입니다(docs/guides/T39.md). 맥락은 packages/sdk-java이고 루트에서
# npm run java:demo:image로 만듭니다. 베이스 이미지는 샘플(sample/Dockerfile)과 같은 태그를 digest로 고정합니다.
FROM maven:3.9.16-eclipse-temurin-21@sha256:99e61abcff91a9b1333463bd8451fb18495d6eba9250ac66a338b518f8278320 AS build
WORKDIR /build
COPY . .
# 테스트는 npm run java:test에서 합니다. Maven 저장소는 빌드 캐시에 두어 다시 받지 않습니다.
RUN --mount=type=cache,target=/root/.m2 mvn -B -q -Dmaven.test.skip=true -pl demo -am package

FROM eclipse-temurin:21.0.13_9-jre-noble@sha256:b4f9d2a0bc273417cf5219b7b832bbf0493ed500b7b57d5001d9f83374659060
WORKDIR /app
COPY --from=build /build/demo/target/glasspod-demo.jar app.jar
USER 1000:1000
EXPOSE 3000
# exec 형식이라 java가 PID 1로 SIGTERM을 받습니다. 힙 한도 같은 JVM 설정은 JAVA_TOOL_OPTIONS로 줍니다.
ENTRYPOINT ["java", "-jar", "app.jar"]
