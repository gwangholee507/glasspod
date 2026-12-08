# Java SDK 확인용 샘플 앱 이미지입니다(docs/guides/T31.md). 맥락은 packages/sdk-java이고 루트에서
# npm run java:sample:image로 만듭니다. 베이스 이미지는 공개된 지 2주가 지난 태그를 digest로 고정합니다.
FROM maven:3.9.16-eclipse-temurin-21@sha256:99e61abcff91a9b1333463bd8451fb18495d6eba9250ac66a338b518f8278320 AS build
WORKDIR /build
COPY . .
# 테스트는 npm run java:test에서 합니다. Maven 저장소는 빌드 캐시에 두어 다시 받지 않습니다.
RUN --mount=type=cache,target=/root/.m2 mvn -B -q -Dmaven.test.skip=true package

FROM eclipse-temurin:21.0.13_9-jre-noble@sha256:b4f9d2a0bc273417cf5219b7b832bbf0493ed500b7b57d5001d9f83374659060
WORKDIR /app
COPY --from=build /build/sample/target/glasspod-sample.jar app.jar
USER 1000:1000
EXPOSE 8080
# exec 형식이라 java가 PID 1로 SIGTERM을 받습니다.
ENTRYPOINT ["java", "-jar", "app.jar"]
