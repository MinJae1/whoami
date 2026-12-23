# 온라인 양세찬 게임

설치할 패키지 없이 Node.js 18 이상이면 실행됩니다.

- 실행: `node server.js` 후 http://localhost:3000
- 테스트: `node --test`
- 배포(Render): 이 폴더를 GitHub 저장소 최상위에 올리고 Render에서 New > Blueprint로 저장소를 선택하면 `render.yaml`대로 배포됩니다.

방 정보는 서버 메모리에만 있어 서버가 재시작되면 진행 중인 방은 사라집니다. 서버는 한 대로만 실행하세요.
제시어는 `words.js`에서 고칩니다.

화면 테마는 기본, 엑셀, AI 채팅 세 가지이며 각자 자기 화면에서만 바뀝니다.
