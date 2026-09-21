export class StoryManager {
  constructor() {
    this.screen = document.getElementById('storyScreen');
    this.bg = document.getElementById('storyBg');
    this.spriteLeft = document.getElementById('storySpriteLeft');
    this.spriteRight = document.getElementById('storySpriteRight');
    this.speakerUI = document.getElementById('storySpeaker');
    this.textUI = document.getElementById('storyText');
    this.container = document.getElementById('storyTextContainer');
    this.btnStart = document.getElementById('btnStartStory');
    
    this.storyData = null;
    this.currentDialogues = [];
    this.currentIndex = 0;
    this.typingInterval = null;
    this.isTyping = false;

    if (this.btnStart) {
      this.btnStart.addEventListener('click', () => this.startStoryMode());
    }
    if (this.container) {
      this.container.addEventListener('click', () => this.nextDialogue());
    }
  }

  async loadData() {
    if (this.storyData) return;
    try {
      const res = await fetch('data/story.json');
      this.storyData = await res.json();
    } catch (err) {
      console.error("스토리 데이터 로드 실패:", err);
    }
  }

  async startStoryMode() {
    await this.loadData();
    if (!this.storyData) return;
    
    const prologue = this.storyData.chapters[0];
    this.currentDialogues = prologue.dialogues;
    this.currentIndex = 0;
    
    document.querySelectorAll('.screen').forEach(el => el.classList.remove('active'));
    this.screen.hidden = false;
    this.screen.classList.add('active');
    
    this.bg.style.backgroundImage = `url('${prologue.bg}')`;
    
    // 초기화 - 양쪽 캐릭터 스탠딩 띄우기
    const leoInfo = this.storyData.characters['leo'];
    const claraInfo = this.storyData.characters['clara'];
    
    if (leoInfo && leoInfo.avatar) {
      this.spriteLeft.src = leoInfo.avatar;
      this.spriteLeft.style.opacity = 1;
    }
    if (claraInfo && claraInfo.avatar) {
      this.spriteRight.src = claraInfo.avatar;
      this.spriteRight.style.opacity = 1;
    }
    
    this.showCurrentDialogue();
  }

  showCurrentDialogue() {
    if (this.currentIndex >= this.currentDialogues.length) {
      this.endStory();
      return;
    }
    
    const d = this.currentDialogues[this.currentIndex];
    const charInfo = this.storyData.characters[d.speaker] || { name: d.speaker };
    
    this.speakerUI.textContent = charInfo.name;
    
    // 말하는 사람 강조 (어둡게/밝게 처리)
    if (d.speaker === 'leo') {
      this.spriteLeft.classList.remove('dim');
      this.spriteRight.classList.add('dim');
    } else if (d.speaker === 'clara') {
      this.spriteRight.classList.remove('dim');
      this.spriteLeft.classList.add('dim');
    } else {
      this.spriteLeft.classList.remove('dim');
      this.spriteRight.classList.remove('dim');
    }

    this.typeText(d.text);
  }

  typeText(fullText) {
    if (this.typingInterval) clearInterval(this.typingInterval);
    this.textUI.innerHTML = '';
    this.isTyping = true;
    let i = 0;
    
    this.typingInterval = setInterval(() => {
      this.textUI.innerHTML += fullText.charAt(i);
      i++;
      if (i >= fullText.length) {
        clearInterval(this.typingInterval);
        this.isTyping = false;
      }
    }, 40);
  }

  nextDialogue() {
    if (this.isTyping) {
      // 타이핑 중 클릭 시 즉시 완료
      clearInterval(this.typingInterval);
      this.isTyping = false;
      this.textUI.innerHTML = this.currentDialogues[this.currentIndex].text;
    } else {
      this.currentIndex++;
      this.showCurrentDialogue();
    }
  }

  async endStory() {
    this.screen.classList.remove('active');
    this.screen.hidden = true;
    
    const api = window.LINKBEAT_API;
    if (api && api.playBuiltin) {
      const catalog = api.getCatalog();
      const firstSong = catalog.find(s => s.file === 'fur_elise.mp3' || s.title.includes('엘리제'));
      
      if (firstSong) {
        document.getElementById('home').classList.remove('active');
        
        // playBuiltin는 분석(Analyze)까지 모두 처리합니다.
        await api.playBuiltin(firstSong.file);
        
        // 분석 완료 후 약간의 딜레이 뒤 게임 시작
        setTimeout(() => {
          api.startGame();
        }, 500);
      } else {
        api.show('home');
      }
    } else {
      document.getElementById('home').classList.add('active');
    }
  }
}

// 초기화
window.addEventListener('DOMContentLoaded', () => {
  window.storyManager = new StoryManager();
});
